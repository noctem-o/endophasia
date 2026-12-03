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
	const wb = useWorkbench(active && entry.broker === "available", false, entry.selector);
	useLayoutEffect(() => report(entry.selector, wb), [entry.selector, report, wb]);
	useLayoutEffect(() => () => report(entry.selector, null), [entry.selector, report]);
	return null;
}
