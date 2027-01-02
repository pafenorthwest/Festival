import { createMemo } from "solid-js";

export function SchedulingCapacityNumberField(props: {
	label: string;
	value: number;
	min: number;
	max?: number;
	step?: "any";
	readOnly?: boolean;
	onChange: (value: number) => void;
}) {
	const value = createMemo(() => props.value);
	const readOnly = createMemo(() => props.readOnly ?? false);
	const displayValue = () => {
		// Restore the stored value when changing between editable and default fields.
		readOnly();
		return value();
	};
	return (
		<label class="field">
			<span>{props.label}</span>
			<input
				type="number"
				required
				min={props.min}
				max={props.max}
				step={props.step}
				readOnly={readOnly()}
				value={displayValue()}
				onInput={(event) => {
					const next = event.currentTarget.valueAsNumber;
					// Keep an empty or incomplete draft editable. Native required
					// validation blocks submission until it contains a number.
					if (Number.isFinite(next)) props.onChange(next);
				}}
			/>
		</label>
	);
}
