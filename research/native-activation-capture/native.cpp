#include "build.h"
#include "ggml-backend.h"
#include "gguf.h"
#include "llama.h"
#include "llama-ext.h"
#include "nlohmann/json.hpp"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <limits>
#include <memory>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
#include <vector>

using json = nlohmann::json;
using clock_type = std::chrono::steady_clock;

static constexpr int max_tokens = 64;
static constexpr int max_dim = 8192;
static constexpr int max_records = 512;
static constexpr int max_bytes = 16 * 1024 * 1024;
static constexpr int max_logit_bytes = 32 * 1024 * 1024;
static constexpr size_t mib = 1ull << 20;
static constexpr size_t graph_reserve = 128 * mib;
static constexpr size_t sizing_bootstrap = 512 * mib;

static bool fits_device(size_t required, size_t free, size_t margin) {
    return free >= margin && required <= free - margin;
}

struct failure : std::runtime_error {
    const char * code;
    failure(const char * code, const char * message) : std::runtime_error(message), code(code) {}
};

static void require(bool condition, const char * code, const char * message) {
    if (!condition) {
        throw failure(code, message);
    }
}

static int integer(const json & v, int lo, int hi) {
    require(v.is_number_integer() && v >= lo && v <= hi, "INVALID_PLAN", "integer out of range");
    return v.get<int>();
}

static std::vector<int> integers(const json & v, int lo, int hi, size_t limit) {
    require(v.is_array() && v.size() <= limit, "INVALID_PLAN", "invalid integer list");
    std::vector<int> out;
    for (const auto & item : v) {
        out.push_back(integer(item, lo, hi));
    }
    return out;
}

struct topology {
    int layers;
    int start;
    int end;
    int passes;
    int block;
    int gate_rank;
    bool varying;

    int slots() const {
        return layers + (passes - 1) * (end - start);
    }

    int slot(int layer, int pass) const {
        return pass <= 0 ? layer : layers + (pass - 1) * (end - start) + layer - start;
    }

    int visit(int layer, int pass) const {
        return layer + (pass >= 0 ? pass : block && layer >= end ? passes - 1 : 0) * (end - start);
    }
};

struct file_close {
    void operator()(FILE * f) const { fclose(f); }
};

struct run_lock {
    const int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    ~run_lock() { if (fd >= 0) close(fd); }
    void acquire() const {
        require(fd >= 0, "RESOURCE_FAILURE", "could not create local execution lock");
        sockaddr_un addr{};
        addr.sun_family = AF_UNIX;
        const int length = snprintf(addr.sun_path + 1, sizeof(addr.sun_path) - 1, "endo-native-capture-%u", getuid());
        require(length > 0 && size_t(length) < sizeof(addr.sun_path) - 1 &&
                bind(fd, reinterpret_cast<const sockaddr *>(&addr), offsetof(sockaddr_un, sun_path) + 1 + length) == 0,
                "BUSY", "another capture is active for this user");
    }
};

struct site {
    std::string name;
    std::string hook;
    int layer;
    int pass;
};

struct record {
    size_t selector;
    int position;
    const char * unavailable = "not-observed";
    std::vector<uint8_t> bytes;
    json tensor;
};

struct capture {
    const std::vector<site> & sites;
    std::vector<record> records;
    std::vector<unsigned> seen;
    size_t budget;
    size_t used = 0;
    size_t tensors = 0;
    int width;
    int first = 0;
    int count = 0;
    bool callback_failed = false;

    capture(const std::vector<site> & sites, size_t budget, int width)
        : sites(sites), seen(sites.size()), budget(budget), width(width) {}

    static bool callback(ggml_tensor * tensor, bool ask, void * opaque) noexcept {
        auto & s = *static_cast<capture *>(opaque);
        if (s.callback_failed || !s.count) {
            return !ask;
        }
        const char * name = ggml_get_name(tensor);
        for (size_t i = 0; i < s.sites.size(); i++) {
            if (s.sites[i].name != name) {
                continue;
            }
            if (ask) {
                return std::any_of(s.records.begin(), s.records.end(), [&](const record & r) {
                    return r.selector == i && r.position >= s.first && r.position < s.first + s.count;
                });
            }
            try {
                s.collect(i, tensor);
            } catch (...) {
                s.callback_failed = true;
            }
            return true;
        }
        return !ask;
    }

    void collect(size_t i, const ggml_tensor * t) {
        ++tensors;
        const bool duplicate = ++seen[i] != 1;
        const size_t element = t->type == GGML_TYPE_F32 ? 4 : t->type == GGML_TYPE_F16 ? 2 : 0;
        const size_t row = element * width;
        const auto buffer = t->buffer;
        const auto buft = buffer ? ggml_backend_buffer_get_type(buffer) : nullptr;
        const auto device = buft ? ggml_backend_buft_get_device(buft) : nullptr;
        const auto registry = device ? ggml_backend_dev_backend_reg(device) : nullptr;
        std::string_view storage;
        if (buft == ggml_backend_cpu_buffer_type()) {
            storage = "CPU";
        } else if (registry && std::string_view(ggml_backend_reg_name(registry)) == "CUDA") {
            if (buft == ggml_backend_dev_buffer_type(device)) {
                storage = "CUDA";
            } else if (buft == ggml_backend_dev_host_buffer_type(device)) {
                storage = "CPU";
            }
        }
        const bool expected_op = sites[i].hook == "l_out" ? t->op == GGML_OP_ADD :
            t->op == GGML_OP_MUL || t->op == GGML_OP_RMS_NORM || t->op == GGML_OP_GET_ROWS;
        for (auto & r : records) {
            if (r.selector != i || r.position < first || r.position >= first + count) {
                continue;
            }
            if (duplicate) {
                r.unavailable = "ambiguous-name";
                r.bytes.clear();
            } else if (!expected_op) {
                r.unavailable = "unsupported-operation";
            } else if (!element) {
                r.unavailable = "unsupported-dtype";
            } else if (t->view_src || t->ne[0] != width || t->ne[1] != count || t->ne[2] != 1 || t->ne[3] != 1 ||
                       t->nb[0] != element || t->nb[1] != row || t->nb[2] != row * count || t->nb[3] != row * count) {
                r.unavailable = "unsupported-layout";
            } else if (!t->data || storage.empty()) {
                r.unavailable = "unsupported-storage";
            } else if (row > budget - used) {
                r.unavailable = "capture-budget";
            } else {
                r.bytes.resize(row);
                const int token_row = r.position - first;
                ggml_backend_tensor_get(t, r.bytes.data(), token_row * row, row);
                used += row;
                r.tensor = {
                    {"name", sites[i].name}, {"operation", ggml_op_name(t->op)}, {"dtype", element == 4 ? "f32" : "f16"},
                    {"shape", t->ne}, {"strides", t->nb}, {"row", token_row}, {"storage", storage},
                };
                r.unavailable = nullptr;
            }
        }
    }
};

static bool no_collection(ggml_tensor *, bool, void *) {
    return false;
}

static size_t peak_rss_kib() {
    std::ifstream status("/proc/self/status");
    std::string line;
    while (std::getline(status, line)) {
        if (line.rfind("VmHWM:", 0) == 0) {
            return std::stoull(line.substr(6));
        }
    }
    throw failure("RESOURCE_FAILURE", "could not read process VmHWM");
}

struct output_file {
    std::unique_ptr<FILE, file_close> file;
    explicit output_file(const char * name) : file(fopen(name, "wbx")) {
        require(bool(file), "IO_FAILURE", "could not exclusively create output");
    }
    void write(const void * data, size_t length) {
        require(fwrite(data, 1, length, file.get()) == length, "IO_FAILURE", "output write failed");
    }
    void close() {
        require(fclose(file.release()) == 0, "IO_FAILURE", "output close failed");
    }
};

static json run(FILE * model_file, const json & plan) {
    const auto architecture = plan.at("architecture").get<std::string>();
    const auto mode = plan.at("condition").get<std::string>();
    const auto backend = plan.at("backend").get<std::string>();
    const bool graph_diagnostics = plan.value("cudaGraphDiagnostics", false);
    require(architecture == "llama" || architecture == "inkling2_loop", "UNSUPPORTED_ARCHITECTURE", "unsupported architecture");
    require(mode == "A" || mode == "B" || mode == "C" || mode == "D", "INVALID_PLAN", "unknown condition");
    require(backend == "cpu" || backend == "cuda", "INVALID_PLAN", "unknown backend");
    const int context = integer(plan.at("context"), 32, 256);
    const int threads = integer(plan.at("threads"), 1, 4);
    const int records = integer(plan.at("maxRecords"), 1, max_records);
    const int bytes = integer(plan.at("maxBytes"), 1, max_bytes);
    const auto tokens = integers(plan.at("tokens"), 0, 262143, max_tokens);
    require(!tokens.empty() && tokens.size() <= size_t(context), "INVALID_PLAN", "invalid token count");
    const int prefill = integer(plan.at("prefill"), 1, tokens.size());
    const auto positions = integers(plan.at("positions"), 0, tokens.size() - 1, max_tokens);
    const auto & selection = plan.at("selectors");
    require(selection.is_array() && selection.size() <= 32 &&
            (mode == "C" ? !selection.empty() && !positions.empty() && selection.size() * positions.size() <= size_t(records) :
                           selection.empty() && positions.empty()),
            "INVALID_PLAN", "capture selections do not fit the record budget or condition");
    require(std::is_sorted(positions.begin(), positions.end()) &&
            std::adjacent_find(positions.begin(), positions.end()) == positions.end(), "INVALID_PLAN", "positions must be sorted and unique");

    struct stat model_stat{};
    constexpr size_t gib = 1ull << 30;
    require(fstat(fileno(model_file), &model_stat) == 0 && S_ISREG(model_stat.st_mode) && model_stat.st_size > 0 &&
            uint64_t(model_stat.st_size) <= (backend == "cpu" ? 2 * gib : 18 * gib),
            "RESOURCE_FAILURE", "GGUF exceeds the backend file size budget or is not regular");
    const std::unique_ptr<gguf_context, decltype(&gguf_free)> header(
        gguf_init_from_file_ptr(model_file, {true, nullptr}), gguf_free);
    require(bool(header), "MODEL_HEADER", "could not read GGUF metadata");
    auto key = [&](const std::string & name) { return gguf_find_key(header.get(), name.c_str()); };
    auto text = [&](const std::string & name, bool mandatory) -> json {
        const auto id = key(name);
        if (!mandatory && id < 0) {
            return nullptr;
        }
        require(id >= 0 && gguf_get_kv_type(header.get(), id) == GGUF_TYPE_STRING,
                "MODEL_HEADER", "missing or invalid GGUF string");
        const char * value = gguf_get_val_str(header.get(), id);
        require(std::strlen(value) > 0 && std::strlen(value) <= 256, "MODEL_HEADER", "invalid GGUF string length");
        return value;
    };
    auto number = [&](const std::string & name, int max) {
        const auto id = key(name);
        require(id >= 0 && gguf_get_kv_type(header.get(), id) == GGUF_TYPE_UINT32,
                "MODEL_HEADER", "missing or invalid GGUF integer");
        const auto n = gguf_get_val_u32(header.get(), id);
        require(n <= unsigned(max), "MODEL_HEADER", "GGUF integer is out of range");
        return int(n);
    };
    require(text("general.architecture", true) == architecture, "UNSUPPORTED_ARCHITECTURE", "GGUF architecture does not match selection");
    require(key("split.count") < 0, "UNSUPPORTED_MODEL", "split GGUFs are unsupported");
    const int file_type = number("general.file_type", 65535);
    require(file_type == LLAMA_FTYPE_MOSTLY_Q8_0 || file_type == LLAMA_FTYPE_MOSTLY_Q4_K_S ||
            file_type == LLAMA_FTYPE_MOSTLY_Q4_K_M, "UNSUPPORTED_MODEL", "this reader supports Q8_0 and Q4_K GGUFs only");
    const int width = number(architecture + ".embedding_length", max_dim);
    const int layers = number(architecture + ".block_count", 256);
    require(width > 0 && layers > 0, "MODEL_HEADER", "invalid model dimensions");
    topology map{layers, 0, 0, 1, 0, 0, false};
    if (architecture == "inkling2_loop") {
        map.start = number(architecture + ".loop.start", layers);
        map.end = number(architecture + ".loop.end", layers);
        map.passes = number(architecture + ".loop.count", 64);
        map.block = number(architecture + ".attn_res.block_size", layers);
        map.gate_rank = number(architecture + ".loop.gate_rank", max_dim);
        const auto var = key(architecture + ".loop.varying");
        if (var >= 0) {
            require(gguf_get_kv_type(header.get(), var) == GGUF_TYPE_BOOL, "MODEL_HEADER", "invalid recurrence mode");
            map.varying = gguf_get_val_bool(header.get(), var);
        }
        require(map.start > 0 && map.end > map.start && map.block > 0 && map.gate_rank > 0 &&
                map.start % map.block == 0 && map.end % map.block == 0 &&
                map.passes >= (map.varying ? 1 : 2) && map.slots() <= 256,
                "MODEL_HEADER", "invalid recurrence geometry");
    }

    std::vector<site> sites;
    std::set<std::string> names;
    for (const auto & spec : selection) {
        const auto hook = spec.at("hook").get<std::string>();
        const int layer = spec.at("layer").is_null() ? -1 : integer(spec.at("layer"), 0, layers - 1);
        const int pass = spec.at("pass").is_null() ? -1 : integer(spec.at("pass"), 0, map.passes - 1);
        const bool in_core = map.block && layer >= map.start && layer < map.end;
        require((hook == "l_out" && layer >= 0 && in_core == (pass >= 0)) ||
                (hook == "result_norm" && layer < 0 && pass < 0), "INVALID_PLAN", "unsupported hook coordinate");
        const std::string name = layer < 0 ? hook : hook + "-" + std::to_string(map.slot(layer, pass));
        require(names.insert(name).second, "INVALID_PLAN", "duplicate selector");
        sites.push_back({name, hook, layer, pass});
    }

    capture state(sites, bytes, width);
    for (size_t i = 0; i < sites.size(); i++) {
        for (const int position : positions) {
            state.records.push_back({i, position});
        }
    }
    llama_log_set([](ggml_log_level level, const char * message, void * diagnostics) {
        if (level == GGML_LOG_LEVEL_ERROR || level == GGML_LOG_LEVEL_WARN ||
            (diagnostics && (strstr(message, "sched_reserve: graph:") || strstr(message, "CUDA Graph id ") ||
                strstr(message, "CUDA graph warmup") || strstr(message, "disabling CUDA graphs") ||
                strstr(message, "CUDA graph update failed")))) {
            fputs(message, stderr);
        }
    }, graph_diagnostics ? &state : nullptr);
    llama_backend_init();
    ggml_backend_dev_t devices[2] = {nullptr, nullptr};
    auto model_params = llama_model_default_params();
    model_params.devices = devices;
    model_params.n_gpu_layers = 0;
    model_params.load_mtp = false;
    size_t margin = 0;
    size_t nvml_free = 0;
    if (backend == "cuda") {
        fputs("NATIVE_STAGE cuda-device\n", stderr);
        margin = size_t(integer(plan.at("cudaMarginMiB"), 128, 8192)) * mib;
        nvml_free = size_t(integer(plan.at("cudaFreeMiB"), 1, 1048576)) * mib;
        require(fits_device(sizing_bootstrap, nvml_free, margin), "BACKEND_BUDGET", "insufficient VRAM to start CUDA sizing");
        devices[0] = ggml_backend_dev_by_name("CUDA0");
        require(devices[0] && ggml_backend_dev_type(devices[0]) == GGML_BACKEND_DEVICE_TYPE_GPU &&
                !std::getenv("GGML_CUDA_ENABLE_UNIFIED_MEMORY"), "BACKEND_UNAVAILABLE", "requires discrete CUDA0 without unified memory");
        model_params.n_gpu_layers = -1;
        model_params.split_mode = LLAMA_SPLIT_MODE_NONE;
    }
    auto params = llama_context_default_params();
    params.n_ctx = context;
    params.n_batch = params.n_ubatch = max_tokens;
    params.n_seq_max = 1;
    params.n_threads = params.n_threads_batch = threads;
    params.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_DISABLED;
    params.pooling_type = LLAMA_POOLING_TYPE_NONE;
    params.offload_kqv = params.op_offload = backend == "cuda";
    params.embeddings = mode == "D";
    params.cb_eval = mode == "B" ? no_collection : mode == "C" ? capture::callback : nullptr;
    params.cb_eval_user_data = mode == "C" ? &state : nullptr;
    auto load_model = [&](const llama_model_params & mparams) {
        require(fseek(model_file, 0, SEEK_SET) == 0, "IO_FAILURE", "could not rewind GGUF");
        return std::unique_ptr<llama_model, decltype(&llama_model_free)>(
            llama_model_load_from_file_ptr(model_file, mparams), llama_model_free);
    };
    json budget = nullptr;
    if (backend == "cuda") {
        fputs("NATIVE_STAGE cuda-size-plan\n", stderr);
        size_t driver_free = 0;
        size_t driver_total = 0;
        ggml_backend_dev_memory(devices[0], &driver_free, &driver_total);
        require(driver_total > 0, "BACKEND_UNAVAILABLE", "CUDA free-memory query failed");
        const int64_t tensor_count = gguf_get_n_tensors(header.get());
        require(tensor_count > 0 && tensor_count <= 100000, "MODEL_HEADER", "tensor count exceeds size-plan bound");
        size_t tensor_bytes = 0;
        for (int64_t i = 0; i < tensor_count; ++i) {
            const size_t n = gguf_get_tensor_size(header.get(), i);
            require(n <= size_t(model_stat.st_size) - tensor_bytes, "MODEL_HEADER", "GGUF tensor sizes exceed file size");
            tensor_bytes += n;
        }

        auto sizing_params = model_params;
        sizing_params.no_alloc = true;
        sizing_params.load_mode = LLAMA_LOAD_MODE_NONE;
        auto sizing_context = params;
        sizing_context.cb_eval = nullptr;
        sizing_context.cb_eval_user_data = nullptr;
        llama_memory_breakdown_data device_bytes;
        uint32_t effective_context = 0;
        {
            auto sizing_model = load_model(sizing_params);
            require(bool(sizing_model), "SIZE_PLAN_MODEL", "could not size model buffers");
            const std::unique_ptr<llama_context, decltype(&llama_free)> sizing(
                llama_init_from_model(sizing_model.get(), sizing_context), llama_free);
            require(bool(sizing), "SIZE_PLAN_CONTEXT", "could not size context or compute buffers");
            effective_context = llama_n_ctx(sizing.get());
            for (const auto & [buft, bytes] : llama_get_memory_breakdown(sizing.get())) {
                if (!ggml_backend_buft_is_host(buft) && ggml_backend_buft_get_device(buft) == devices[0]) {
                    device_bytes.model += bytes.model;
                    device_bytes.context += bytes.context;
                    device_bytes.compute += bytes.compute;
                }
            }
        }
        size_t after_sizing_free = 0;
        ggml_backend_dev_memory(devices[0], &after_sizing_free, &driver_total);
        require(driver_total > 0 && device_bytes.model > 0 && device_bytes.compute > 0,
                "SIZE_PLAN_CONTEXT", "could not verify device sizing");
        const size_t live_free = std::min({nvml_free, driver_free, after_sizing_free});
        const size_t driver_delta = nvml_free - live_free;
        const size_t required_after_init = std::max(tensor_bytes, device_bytes.model) +
            device_bytes.context + device_bytes.compute + graph_reserve;
        budget = {
            {"ggufTensorCount", tensor_count}, {"ggufTensorBytes", tensor_bytes}, {"deviceModelBytes", device_bytes.model},
            {"contextBytes", device_bytes.context}, {"computeBytes", device_bytes.compute}, {"graphReserveBytes", graph_reserve},
            {"marginBytes", margin}, {"nvmlFreeBytes", nvml_free}, {"driverFreeBeforeSizingBytes", driver_free},
            {"driverFreeAfterSizingBytes", after_sizing_free}, {"driverDeltaBytes", driver_delta},
            {"requiredBytes", required_after_init + driver_delta}, {"effectiveContext", effective_context},
            {"batch", sizing_context.n_batch}, {"ubatch", sizing_context.n_ubatch},
            {"keyCache", ggml_type_name(params.type_k)}, {"valueCache", ggml_type_name(params.type_v)},
        };
        std::cerr << "CUDA_BUDGET " << budget.dump() << '\n';
        require(fits_device(required_after_init, live_free, margin), "BACKEND_BUDGET", "sized CUDA run and caller margin exceed live free VRAM");
    }
    if (devices[0]) {
        fputs("NATIVE_STAGE model-load\n", stderr);
    }
    const auto model = load_model(model_params);
    require(bool(model), "MODEL_LOAD", "llama.cpp could not load GGUF");
    require(llama_model_n_layer(model.get()) == map.slots() && llama_model_n_embd(model.get()) == width,
            "UNSUPPORTED_MODEL", "loaded topology does not match the capture coordinate mapping");
    const int vocab = llama_vocab_n_tokens(llama_model_get_vocab(model.get()));
    require(vocab > 0 && vocab <= 262144 && size_t(vocab) * (tokens.size() - prefill + 1) * 4 <= max_logit_bytes &&
            std::all_of(tokens.begin(), tokens.end(), [&](int id) { return id < vocab; }),
            "INVALID_PLAN", "invalid vocabulary, token ID or logit budget");
    if (devices[0]) {
        fputs("NATIVE_STAGE context-init\n", stderr);
    }
    const std::unique_ptr<llama_context, decltype(&llama_free)> ctx(llama_init_from_model(model.get(), params), llama_free);
    require(bool(ctx), "CONTEXT_INIT", "could not initialize inference context");
    size_t free_before_inference = 0;
    size_t free_after_inference = 0;
    if (devices[0]) {
        fputs("NATIVE_STAGE cuda-inference-admission\n", stderr);
        size_t total = 0;
        ggml_backend_dev_memory(devices[0], &free_before_inference, &total);
        require(total > 0 && fits_device(graph_reserve, free_before_inference, margin),
                "BACKEND_BUDGET", "allocated context did not leave the live graph reserve and margin");
    }
    require(llama_n_ubatch(ctx.get()) >= unsigned(prefill) && llama_n_batch(ctx.get()) >= unsigned(prefill) &&
            llama_n_seq_max(ctx.get()) == 1, "UNSUPPORTED_BATCH", "prefill would not fit in one physical microbatch");
    const std::unique_ptr<llama_batch_ext, decltype(&llama_batch_ext_free)> batch(
        llama_batch_ext_init(ctx.get()), llama_batch_ext_free);
    require(bool(batch), "CONTEXT_INIT", "batch allocation failed");

    output_file logits("logits.bin");
    std::unique_ptr<output_file> embeddings;
    if (mode == "D") {
        embeddings = std::make_unique<output_file>("embeddings.bin");
    }
    double prefill_ms = 0, decode_ms = 0;
    if (devices[0]) {
        fputs("NATIVE_STAGE inference\n", stderr);
    }
    for (int start = 0; start < int(tokens.size()); start += state.count) {
        state.first = start;
        state.count = start == 0 ? prefill : 1;
        std::fill(state.seen.begin(), state.seen.end(), 0);
        llama_batch_ext_clear(batch.get());
        for (int row = 0; row < state.count; ++row) {
            const llama_pos pos = start + row;
            require(llama_batch_ext_add_token(batch.get(), 0, tokens[pos]) == row &&
                    llama_batch_ext_set_pos(batch.get(), row, &pos) &&
                    llama_batch_ext_set_output_logits(batch.get(), row, true), "UNSUPPORTED_BATCH", "could not set exact token rows");
        }
        const auto t0 = clock_type::now();
        require(llama_process(ctx.get(), LLAMA_PROCESS_TYPE_DECODE, batch.get()) == 0, "INFERENCE_FAILURE", "decode call failed");
        llama_synchronize(ctx.get());
        const double elapsed = std::chrono::duration<double, std::milli>(clock_type::now() - t0).count();
        (start == 0 ? prefill_ms : decode_ms) += elapsed;
        require(!state.callback_failed, "CAPTURE_FAILURE", "callback could not collect or record data");
        const auto * last = llama_get_logits_ith(ctx.get(), state.count - 1);
        require(last != nullptr, "INFERENCE_FAILURE", "missing final logits");
        logits.write(last, vocab * sizeof(float));
        if (embeddings) {
            for (int row = 0; row < state.count; ++row) {
                const auto * emb = llama_get_embeddings_ith(ctx.get(), row);
                require(emb != nullptr, "INFERENCE_FAILURE", "missing public embedding row");
                embeddings->write(emb, width * sizeof(float));
            }
        }
    }
    logits.close();
    if (embeddings) {
        embeddings->close();
    }
    if (devices[0]) {
        size_t total = 0;
        ggml_backend_dev_memory(devices[0], &free_after_inference, &total);
        require(total > 0, "RESOURCE_FAILURE", "could not sample device free memory after inference");
    }

    size_t offset = 0;
    json observations = json::array();
    if (mode == "C") {
        output_file payload("tensors.bin");
        for (const auto & r : state.records) {
            json entry = {{"selector", r.selector}, {"position", r.position}};
            if (r.unavailable) {
                entry["basis"] = "UNAVAILABLE";
                entry["reason"] = r.unavailable;
            } else {
                entry["basis"] = "OBSERVED";
                entry["tensor"] = r.tensor;
                entry["offset"] = offset;
                entry["length"] = r.bytes.size();
                payload.write(r.bytes.data(), r.bytes.size());
                offset += r.bytes.size();
            }
            observations.push_back(std::move(entry));
        }
        payload.close();
    }
    const auto perf = llama_perf_context(ctx.get());
    return {
        {"engine", engine_revision}, {"build", build_configuration}, {"runtime", llama_print_system_info()},
        {"modelName", text("general.name", false)}, {"fileType", file_type},
        {"quantizationVersion", number("general.quantization_version", 65535)},
        {"tokenizerModel", text("tokenizer.ggml.model", true)}, {"tokenizerPre", text("tokenizer.ggml.pre", false)},
        {"width", width}, {"vocab", vocab}, {"layers", layers}, {"effectiveContext", llama_n_ctx(ctx.get())},
        {"nBatch", llama_n_batch(ctx.get())}, {"nUbatch", llama_n_ubatch(ctx.get())},
        {"loop", map.block ? json{{"start", map.start}, {"end", map.end}, {"passes", map.passes},
                                  {"blockSize", map.block}, {"gateRank", map.gate_rank}, {"varying", map.varying}} : json(nullptr)},
        {"peakRssKiB", peak_rss_kib()}, {"prefillMs", prefill_ms}, {"decodeMs", decode_ms},
        {"collectedTensors", state.tensors}, {"capturedBytes", offset}, {"observations", observations},
        {"device", backend == "cpu" ? "CPU" : ggml_backend_dev_description(devices[0])},
        {"cudaBudget", budget},
        {"deviceFree", devices[0] ? json{{"beforeInferenceBytes", free_before_inference},
                                          {"afterInferenceBytes", free_after_inference}} : json(nullptr)},
        {"graph", {{"reused", perf.n_reused}, {"reallocSame", perf.n_reallocs_same}, {"reallocDiff", perf.n_reallocs_diff}}},
    };
}

static void self_test() {
    require(fits_device(999, 1100, 100) && !fits_device(1001, 1100, 100) && !fits_device(0, 99, 100),
            "TEST_FAILURE", "device budget boundary");
    const topology map{10, 2, 8, 4, 2, 8, true};
    require(map.slots() == 28 && map.slot(3, 2) == 17 && map.visit(3, 2) == 15 &&
            map.slot(8, -1) == 8 && map.visit(8, -1) == 26, "TEST_FAILURE", "loop mapping");
    const std::vector<site> sites{{"l_out-0", "l_out", 0, -1}};
    capture state(sites, 8, 2);
    state.records.push_back({0, 1});
    state.count = 2;
    ggml_tensor fake{};
    require(!capture::callback(&fake, true, &state), "TEST_FAILURE", "unselected node requested");
    ggml_set_name(&fake, "l_out-0");
    fake.op = GGML_OP_ADD;
    fake.type = GGML_TYPE_I32;
    require(capture::callback(&fake, true, &state) && state.tensors == 0, "TEST_FAILURE", "ask must not read");
    require(capture::callback(&fake, false, &state) && std::string_view(state.records[0].unavailable) == "unsupported-dtype",
            "TEST_FAILURE", "unsupported dtype must not read");
    require(capture::callback(&fake, false, &state) && std::string_view(state.records[0].unavailable) == "ambiguous-name",
            "TEST_FAILURE", "duplicates must invalidate the first result");

    const std::unique_ptr<ggml_context, decltype(&ggml_free)> graph_ctx(
        ggml_init({64 * 1024, nullptr, true}), ggml_free);
    auto cpu = ggml_backend_init_by_type(GGML_BACKEND_DEVICE_TYPE_CPU, nullptr);
    require(bool(graph_ctx) && cpu, "TEST_FAILURE", "CPU fixture initialization");
    const std::unique_ptr<ggml_backend, decltype(&ggml_backend_free)> owned_cpu(cpu, ggml_backend_free);
    const std::unique_ptr<ggml_backend_sched, decltype(&ggml_backend_sched_free)> scheduler(
        ggml_backend_sched_new(&cpu, nullptr, 1, 16, false, false), ggml_backend_sched_free);
    auto * input = ggml_new_tensor_2d(graph_ctx.get(), GGML_TYPE_F32, 2, 2);
    ggml_set_input(input);
    auto * intermediate = ggml_add(graph_ctx.get(), input, input);
    ggml_set_name(intermediate, "l_out-0");
    auto * final = ggml_add(graph_ctx.get(), intermediate, input);
    ggml_set_output(final);
    auto * graph = ggml_new_graph_custom(graph_ctx.get(), 16, false);
    ggml_build_forward_expand(graph, final);
    require(ggml_backend_sched_alloc_graph(scheduler.get(), graph), "TEST_FAILURE", "allocating graph");
    const float values[] = {1, 2, 5, 7};
    ggml_backend_tensor_set(input, values, 0, sizeof(values));
    state.records = {{0, 1}};
    state.seen[0] = 0;
    ggml_backend_sched_set_eval_callback(scheduler.get(), capture::callback, &state);
    require(ggml_backend_sched_graph_compute(scheduler.get(), graph) == GGML_STATUS_SUCCESS,
            "TEST_FAILURE", "computing fixture graph");
    const float expected[] = {10, 14};
    require(state.records[0].bytes.size() == sizeof(expected) &&
            std::memcmp(state.records[0].bytes.data(), expected, sizeof(expected)) == 0,
            "TEST_FAILURE", "copied row must survive later graph operations");
    state.seen[0] = 0;
    state.collect(0, intermediate);
    require(std::string_view(state.records[0].unavailable) == "capture-budget", "TEST_FAILURE", "exhausted budget");
    state.seen[0] = 0;
    auto view = *intermediate;
    view.view_src = intermediate;
    state.collect(0, &view);
    require(std::string_view(state.records[0].unavailable) == "unsupported-layout", "TEST_FAILURE", "view refusal");
    state.seen[0] = 0;
    auto strided = *intermediate;
    strided.nb[1] *= 2;
    state.collect(0, &strided);
    require(std::string_view(state.records[0].unavailable) == "unsupported-layout", "TEST_FAILURE", "strided layout refusal");
}

int main(int argc, char ** argv) {
    try {
        const uint16_t endian = 1;
        require(*reinterpret_cast<const uint8_t *>(&endian) == 1 && sizeof(float) == 4 && std::numeric_limits<float>::is_iec559,
                "UNSUPPORTED_PLATFORM", "requires little-endian f32 platform");
        if (argc == 2 && std::string_view(argv[1]) == "--self-test") {
            self_test();
            return 0;
        }
        require(argc == 2 && std::string_view(argv[1]) == "--run", "OPT_IN_REQUIRED", "use the bounded Endophasia runner");
        const run_lock lock;
        lock.acquire();
        std::array<char, 32768> input{};
        std::cin.read(input.data(), input.size());
        require(std::cin.eof() && std::cin.gcount() < std::streamsize(input.size()), "INVALID_PLAN", "plan exceeds size limit");
        const auto plan = json::parse(input.data(), input.data() + std::cin.gcount());
        if (plan.at("backend") == "cpu") {
            const rlimit cap{4ull << 30, 4ull << 30};
            require(setrlimit(RLIMIT_AS, &cap) == 0, "RESOURCE_FAILURE", "could not set CPU address space limit");
        }
        const rlimit file_cap{max_logit_bytes, max_logit_bytes};
        require(setrlimit(RLIMIT_FSIZE, &file_cap) == 0, "RESOURCE_FAILURE", "could not set output file limit");
        const std::unique_ptr<FILE, file_close> model(fdopen(dup(3), "rb"));
        require(bool(model), "IO_FAILURE", "requires an open GGUF descriptor at fd 3");
        std::cout << run(model.get(), plan).dump() << '\n';
        return 0;
    } catch (const failure & e) {
        std::cout << json{{"error", e.code}, {"message", e.what()}}.dump() << '\n';
    } catch (const json::exception &) {
        std::cout << R"({"error":"INVALID_PLAN","message":"invalid JSON field or metadata"})" << '\n';
    } catch (const std::exception &) {
        std::cout << R"({"error":"NATIVE_FAILURE","message":"native capture failed"})" << '\n';
    }
    return 1;
}
