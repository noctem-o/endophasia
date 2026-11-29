# Operator-only Inkling maintenance procedure

The observed model process was a worker under an interactive `llama-server` router, not a standalone service. Do not signal the worker or router, close its terminal, or recreate the worker from its argv. The router owns worker launch, IPC and its current lifetime. This procedure uses the router's [documented load and unload endpoints](https://github.com/noctem-o/llama.cpp-endophasia/blob/fa9f928f25a5fc765c7d0d1c7deb64e8f1a762a4/tools/server/README.md#post-modelsunload-unload-a-model); it was **not executed**. Confirm your deployed router supports the same endpoints before agreeing to a window.

1. Choose and announce a maintenance window, pause clients (autoload is normally on), and confirm no in-flight requests. Prepare the native build, pin, model digest, plan and private output directory before the window. Complete the small CUDA calibration without touching production where it fits. Reserve enough of the window for normal model startup and a completion; if you can't bound that restoration, do not unload.
2. In a separate operator shell, use the router URL, not the worker's ephemeral port. Confirm health and the existing loaded model's exact ID and flags. Keep a private snapshot of its configuration. If the API is authenticated, use your existing local credential configuration without pasting or logging a key.

   ```sh
   ROUTER=http://127.0.0.1:8091  # Verify against the active local router.
   curl -fsS --max-time 5 "$ROUTER/health"
   curl -fsS --max-time 5 "$ROUTER/models" | jq -r '.data[] | [.id,.status.value] | @tsv'
   MODEL='exact-loaded-model-id-from-the-table'
   BODY="$(jq -nc --arg model "$MODEL" '{model:$model}')"
   umask 077
   curl -fsS --max-time 5 "$ROUTER/models" > "$WORK/router-before.json"
   ```

3. Only the operator should send the unload request. Record the start time. Confirm the target status is `unloaded`, the router is still healthy and memory has been reclaimed; otherwise restore immediately. Run the [prepared short-context capture](README.md#prepare-the-operator-cuda-and-inkling-experiment) under the agreed deadline, leaving the reserved restoration time. Restore even when sizing, capture or validation fails.

   ```sh
   date -Is
   curl -fsS --max-time 15 -H 'Content-Type: application/json' -d "$BODY" "$ROUTER/models/unload"
   curl -fsS --max-time 5 "$ROUTER/models" | jq --arg model "$MODEL" '.data[] | select(.id == $model) | .status.value'
   nvidia-smi --query-gpu=memory.free --format=csv,noheader
   ```

4. Restore via the same router, which applies its existing worker settings. Confirm the response, poll until the model reports `loaded` within the restoration allowance, confirm router health, then request one short completion through the router. Do not resume clients until it serves; if reload fails or times out, inspect the existing local router console and notify the operator rather than launching an unmanaged worker. Record end time and compare effective launch settings to the private preflight snapshot.

   ```sh
   curl -fsS --max-time 15 -H 'Content-Type: application/json' -d "$BODY" "$ROUTER/models/load"
   # Repeat at a bounded cadence until this reports "loaded".
   curl -fsS --max-time 5 "$ROUTER/models" | jq --arg model "$MODEL" '.data[] | select(.id == $model) | .status.value'
   curl -fsS --max-time 5 "$ROUTER/health"
   jq -nc --arg model "$MODEL" '{model:$model,prompt:"Hello",max_tokens:1,temperature:0}' |
     curl -fsS --max-time 30 -H 'Content-Type: application/json' --data-binary @- "$ROUTER/v1/completions" |
     jq -e '.choices | length > 0'
   date -Is
   ```

The old worker PID and port can change as part of a normal router-owned reload. Worker identity is restored by the router's model ID and effective settings, not by reusing that PID or port.
