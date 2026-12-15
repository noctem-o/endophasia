import { memo, useEffect, useMemo } from "react";
import type { LiveRegistration } from "../model/attachment-routing.ts";
import { useWorkbench } from "../use-workbench.ts";

export type BrokerWorkbench = ReturnType<typeof useWorkbench>;

export const WorkbenchSlot = memo(function WorkbenchSlot({
	selector,
	active,
	available,
	report,
}: {
	selector: LiveRegistration["selector"];
	active: boolean;
	/** Whether the attachment list still says this broker can be reached. */
	available: boolean;
	report(id: string, workbench: BrokerWorkbench | null): void;
}): null {
	const live = useWorkbench(active, false, selector);
	// Reading stops when the registration does, so the last status would otherwise stand as current. It is only the last one reported.
	const wb = useMemo(
		() => (available || live.state.unreachable ? live : { ...live, state: { ...live.state, unreachable: true } }),
		[available, live],
	);
	useEffect(() => report(selector, wb), [selector, report, wb]);
	useEffect(() => () => report(selector, null), [selector, report]);
	return null;
});
