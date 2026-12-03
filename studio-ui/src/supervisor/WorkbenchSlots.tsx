import { useLayoutEffect } from "react";
import type { LiveRegistration } from "../model/attachment-routing.ts";
import { useWorkbench } from "../use-workbench.ts";

export type BrokerWorkbench = ReturnType<typeof useWorkbench>;

export function WorkbenchSlot({
	entry,
	active,
	report,
}: {
	entry: LiveRegistration;
	active: boolean;
	report(id: string, workbench: BrokerWorkbench | null): void;
}): null {
	const wb = useWorkbench(active && entry.availability !== "closed", false, entry.transport);
	useLayoutEffect(() => report(entry.id, wb), [entry.id, report, wb]);
	useLayoutEffect(() => () => report(entry.id, null), [entry.id, report]);
	return null;
}
