import { memo, useEffect, useMemo, useRef } from "react";
import type { LiveRegistration } from "../model/attachment-routing.ts";
import { useWorkbench } from "../use-workbench.ts";

export type BrokerWorkbench = ReturnType<typeof useWorkbench>;

export const WorkbenchSlot = memo(function WorkbenchSlot({
	selector,
	active,
	available,
	closed,
	report,
}: {
	selector: LiveRegistration["selector"];
	active: boolean;
	/** Whether the attachment list still says this broker can be reached. */
	available: boolean;
	/** Whether this registration ended for good. A new launch gets a new one. */
	closed: boolean;
	report(id: string, workbench: BrokerWorkbench | null): void;
}): null {
	const live = useWorkbench(active, false, selector);
	// Reading stops when the registration does, so the last status would otherwise stand as current. It is only the last one reported.
	const wb = useMemo(
		() => (available || live.state.unreachable ? live : { ...live, state: { ...live.state, unreachable: true } }),
		[available, live],
	);
	// The private text goes with the session. One that merely cannot be reached keeps it: unreachable is not ended.
	const { unpair } = live;
	const forget = useRef(unpair);
	forget.current = unpair;
	useEffect(() => {
		if (closed) forget.current();
	}, [closed]);
	useEffect(() => report(selector, wb), [selector, report, wb]);
	useEffect(() => () => report(selector, null), [selector, report]);
	return null;
});
