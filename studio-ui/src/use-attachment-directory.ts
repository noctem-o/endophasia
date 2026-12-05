import { useEffect, useState } from "react";
import { fetchAttachmentDirectory } from "./api.ts";
import type { AttachmentDirectory } from "./model/attachment-routing.ts";

export function useAttachmentDirectory(active: boolean): AttachmentDirectory {
	const [directory, setDirectory] = useState<AttachmentDirectory>(() =>
		document.documentElement.dataset.attachments === "v0"
			? { kind: "routed", entries: [], problem: null }
			: { kind: "legacy" },
	);
	const routed = directory.kind === "routed";
	useEffect(() => {
		if (!active || !routed) return;
		const life = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let reading = false;
		const load = async () => {
			if (reading || life.signal.aborted || document.hidden) return;
			reading = true;
			const answer = await fetchAttachmentDirectory(life.signal);
			reading = false;
			if (life.signal.aborted) return;
			setDirectory(
				(previous) =>
					answer ??
					(previous.kind === "routed"
						? {
								...previous,
								problem: "The attachment list could not be refreshed. Existing sessions are read separately.",
							}
						: previous),
			);
			if (!document.hidden) timer = setTimeout(() => void load(), 3000);
		};
		const visible = () => {
			if (timer !== undefined) clearTimeout(timer);
			timer = undefined;
			void load();
		};
		document.addEventListener("visibilitychange", visible);
		visible();
		return () => {
			life.abort();
			if (timer !== undefined) clearTimeout(timer);
			document.removeEventListener("visibilitychange", visible);
		};
	}, [active, routed]);
	return directory;
}
