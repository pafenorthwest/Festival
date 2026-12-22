import {
	effectiveSchedulingSectionLimits,
	inferClassTypeFromCode,
	isWednesdayDeadlineCode,
	resolveSchedulingClassDateWindow,
	SCHEDULING_CLASS_DEFAULTS,
	type SchedulingCapacityConfig,
} from "@festival/common";
import { createMemo, For, Show } from "solid-js";
import { Button } from "../components/Button.js";

type ClassRule = SchedulingCapacityConfig["classRules"][number];

function normalizeCode(code: string): string {
	return code.trim().toUpperCase();
}

function ClassNumberField(props: {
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

export function SchedulingCapacityClassEditor(props: {
	rule: ClassRule;
	performanceMinutes?: number;
	wednesdayDeadlineDate: string | null;
	onChange: (rule: ClassRule) => void;
}) {
	let codeEditStart: ClassRule | undefined;
	const preset = () =>
		SCHEDULING_CLASS_DEFAULTS.find(
			(item) => item.code === normalizeCode(props.rule.code),
		);
	const dateWindow = () =>
		resolveSchedulingClassDateWindow(props.rule, props.wednesdayDeadlineDate);
	const sectionLimits = () => effectiveSchedulingSectionLimits(props.rule);

	function changeCode(code: string) {
		// Compare with the rule before typing so intermediate text cannot erase overrides.
		const previous = codeEditStart ?? props.rule;
		const normalized = normalizeCode(code);
		const defaults =
			normalized === normalizeCode(previous.code)
				? undefined
				: SCHEDULING_CLASS_DEFAULTS.find((item) => item.code === normalized);
		props.onChange({
			...props.rule,
			code,
			playingMinutes: defaults?.playingMinutes ?? previous.playingMinutes,
			oralMinutes: defaults?.oralMinutes ?? previous.oralMinutes,
			allowTueWedSplit:
				inferClassTypeFromCode(code) === "concerto" &&
				previous.allowTueWedSplit,
		});
	}

	return (
		<>
			<label class="field">
				<span>Scheduling class code</span>
				<input
					required
					maxLength={100}
					list="scheduling-capacity-code-defaults"
					value={props.rule.code}
					onFocus={() => {
						codeEditStart = props.rule;
					}}
					onInput={(event) => changeCode(event.currentTarget.value)}
					onBlur={() => {
						codeEditStart = undefined;
					}}
				/>
			</label>
			<datalist id="scheduling-capacity-code-defaults">
				<For each={SCHEDULING_CLASS_DEFAULTS}>
					{(item) => <option value={item.code} label={item.name} />}
				</For>
			</datalist>
			<div class="scheduling-capacity-fields">
				<ClassNumberField
					label="Playing minutes per entry"
					step="any"
					min={preset()?.additionalParticipant ? 0 : 1 / 60}
					max={440}
					readOnly={preset()?.additionalParticipant}
					value={props.rule.playingMinutes}
					onChange={(playingMinutes) =>
						props.onChange({
							...props.rule,
							playingMinutes,
						})
					}
				/>
				<ClassNumberField
					label="Oral adjudication minutes per entry"
					step="any"
					min={0}
					max={440}
					readOnly={preset()?.additionalParticipant}
					value={props.rule.oralMinutes}
					onChange={(oralMinutes) =>
						props.onChange({
							...props.rule,
							oralMinutes,
						})
					}
				/>
			</div>
			<Show when={props.performanceMinutes !== undefined}>
				<p>
					Published performance minutes: {props.performanceMinutes} (read-only).
					<Show when={props.performanceMinutes !== props.rule.playingMinutes}>
						{" "}
						Scheduling Playing differs from the published value.
					</Show>
				</p>
			</Show>
			<label class="class-checkbox-field">
				<input
					type="checkbox"
					checked={props.rule.sectionLimits !== undefined}
					onChange={(event) => {
						const { min, max } = sectionLimits();
						props.onChange({
							...props.rule,
							sectionLimits: event.currentTarget.checked
								? { min, max }
								: undefined,
						});
					}}
				/>
				<span>Override default section limits</span>
			</label>
			<div class="scheduling-capacity-fields">
				<ClassNumberField
					label="Minimum entries per section"
					min={1}
					max={sectionLimits().max}
					readOnly={sectionLimits().source === "default"}
					value={sectionLimits().min}
					onChange={(min) =>
						props.onChange({
							...props.rule,
							sectionLimits: {
								min,
								max: sectionLimits().max,
							},
						})
					}
				/>
				<ClassNumberField
					label="Maximum entries per section"
					min={sectionLimits().min}
					readOnly={sectionLimits().source === "default"}
					value={sectionLimits().max}
					onChange={(max) =>
						props.onChange({
							...props.rule,
							sectionLimits: {
								min: sectionLimits().min,
								max,
							},
						})
					}
				/>
			</div>
			<p>
				{sectionLimits().source === "default"
					? "Default limits follow Scheduling Playing minutes."
					: "Section limits use a staff override."}
			</p>
			<div class="scheduling-capacity-fields">
				<label class="field">
					<span>Earliest finish date</span>
					<input
						type="date"
						value={dateWindow().earliestFinishDate ?? ""}
						max={dateWindow().latestFinishDate ?? undefined}
						onInput={(event) =>
							props.onChange({
								...props.rule,
								earliestFinishDate: event.currentTarget.value || null,
							})
						}
					/>
				</label>
				<label class="field">
					<span>Latest finish date</span>
					<input
						type="date"
						value={dateWindow().latestFinishDate ?? ""}
						min={dateWindow().earliestFinishDate ?? undefined}
						onInput={(event) =>
							props.onChange({
								...props.rule,
								latestFinishDate: event.currentTarget.value || null,
							})
						}
					/>
				</label>
			</div>
			<p>Both dates are inclusive. Clear a date to remove that limit.</p>
			<Show
				when={
					props.wednesdayDeadlineDate &&
					isWednesdayDeadlineCode(props.rule.code) &&
					!dateWindow().usesWednesdayDefault
				}
			>
				<div>
					<Button
						type="button"
						variant="secondary"
						onClick={() =>
							props.onChange({ ...props.rule, latestFinishDate: undefined })
						}
					>
						Use Wednesday default
					</Button>
				</div>
			</Show>
			<div class="scheduling-capacity-fields">
				<label class="field">
					<span>Required piano type</span>
					<select
						value={props.rule.requiredPianoType ?? ""}
						onChange={(event) => {
							const value = event.currentTarget.value;
							props.onChange({
								...props.rule,
								requiredPianoType:
									value === "grand" || value === "upright" ? value : null,
								minimumPianoCount: value
									? Math.max(1, props.rule.minimumPianoCount)
									: props.rule.minimumPianoCount,
							});
						}}
					>
						<option value="">Any type</option>
						<option value="grand">Grand</option>
						<option value="upright">Upright</option>
					</select>
				</label>
				<ClassNumberField
					label="Minimum number of pianos"
					min={props.rule.requiredPianoType ? 1 : 0}
					max={3}
					value={props.rule.minimumPianoCount}
					onChange={(minimumPianoCount) =>
						props.onChange({
							...props.rule,
							minimumPianoCount,
						})
					}
				/>
			</div>
			<label class="field">
				<span>Other instrument and room requirements</span>
				<textarea
					maxLength={300}
					value={props.rule.otherEquipment}
					onInput={(event) =>
						props.onChange({
							...props.rule,
							otherEquipment: event.currentTarget.value,
						})
					}
				/>
			</label>
			<Show when={inferClassTypeFromCode(props.rule.code) === "concerto"}>
				<label class="class-checkbox-field">
					<input
						type="checkbox"
						checked={props.rule.allowTueWedSplit}
						onChange={(event) =>
							props.onChange({
								...props.rule,
								allowTueWedSplit: event.currentTarget.checked,
							})
						}
					/>
					<span>Allow this Concerto class to span Tuesday and Wednesday</span>
				</label>
			</Show>
		</>
	);
}
