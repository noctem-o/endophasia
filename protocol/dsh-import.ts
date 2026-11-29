export const DSH_NATIVE_RECORDING_PRODUCER_V0 = "dsh-native-import.1";
export const DSH_NATIVE_LIFECYCLE_PRODUCER_V0 = "dsh-native-lifecycle.1";
export const DSH_NATIVE_CHECKPOINT_PRODUCER_V0 = "dsh-native-checkpoint.1";
export const DSH_NATIVE_RECORDING_ID_PREFIX_V0 = "endo.event.dsh-native.";

export function isDshImportProducerV0(producer: string): boolean {
	return (
		producer === DSH_NATIVE_RECORDING_PRODUCER_V0 ||
		producer === DSH_NATIVE_LIFECYCLE_PRODUCER_V0 ||
		producer === DSH_NATIVE_CHECKPOINT_PRODUCER_V0
	);
}
