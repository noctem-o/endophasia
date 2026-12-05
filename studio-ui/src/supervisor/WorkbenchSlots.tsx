import { memo, useEffect } from "react";
import type { LiveRegistration } from "../model/attachment-routing.ts";
import { useWorkbench } from "../use-workbench.ts";

export type BrokerWorkbench = ReturnType<typeof useWorkbench>;

export const WorkbenchSlot = memo(function WorkbenchSlot({
	selector,
	active,
	report,
}: {
	selector: LiveRegistration["selector"];
	active: boolean;
	report(id: string, workbench: BrokerWorkbench | null): void;
}): null {
	const wb = useWorkbench(active, false, selector);
	useEffect(() => report(selector, wb), [selector, report, wb]);
	useEffect(() => () => report(selector, null), [selector, report]);
	return null;
});
