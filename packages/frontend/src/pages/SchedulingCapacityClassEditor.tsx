import {
	effectiveSchedulingSectionLimits,
	inferClassTypeFromCode,
	isWednesdayDeadlineCode,
	resolveSchedulingClassDateWindow,
	SCHEDULING_CLASS_DEFAULTS,
	type SchedulingCapacityConfig,
} from "@festival/common";
import { For, Show } from "solid-js";
import { Button } from "../components/Button.js";

type ClassRule = SchedulingCapacityConfig["classRules"][number];

function normalizeCode(code: string): string {
	return code.trim().toUpperCase();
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
				<label class="field">
					<span>Playing minutes per entry</span>
					<input
						type="number"
						step="any"
						min={preset()?.additionalParticipant ? 0 : 1 / 60}
						max="440"
						required
						readOnly={preset()?.additionalParticipant}
						value={props.rule.playingMinutes}
						onInput={(event) =>
							props.onChange({
								...props.rule,
								playingMinutes: event.currentTarget.valueAsNumber,
							})
						}
					/>
				</label>
				<label class="field">
					<span>Oral adjudication minutes per entry</span>
					<input
						type="number"
						step="any"
						min="0"
						max="440"
						required
						readOnly={preset()?.additionalParticipant}
						value={props.rule.oralMinutes}
						onInput={(event) =>
							props.onChange({
								...props.rule,
								oralMinutes: event.currentTarget.valueAsNumber,
							})
						}
					/>
				</label>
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
				<label class="field">
					<span>Minimum entries per section</span>
					<input
						type="number"
						required
						min="1"
						max={sectionLimits().max}
						readOnly={sectionLimits().source === "default"}
						value={sectionLimits().min}
						onInput={(event) =>
							props.onChange({
								...props.rule,
								sectionLimits: {
									min: event.currentTarget.valueAsNumber,
									max: sectionLimits().max,
								},
							})
						}
					/>
				</label>
				<label class="field">
					<span>Maximum entries per section</span>
					<input
						type="number"
						required
						min={sectionLimits().min}
						readOnly={sectionLimits().source === "default"}
						value={sectionLimits().max}
						onInput={(event) =>
							props.onChange({
								...props.rule,
								sectionLimits: {
									min: sectionLimits().min,
									max: event.currentTarget.valueAsNumber,
								},
							})
						}
					/>
				</label>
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
				<label class="field">
					<span>Minimum number of pianos</span>
					<input
						type="number"
						required
						min={props.rule.requiredPianoType ? 1 : 0}
						max="3"
						value={props.rule.minimumPianoCount}
						onInput={(event) =>
							props.onChange({
								...props.rule,
								minimumPianoCount: event.currentTarget.valueAsNumber,
							})
						}
					/>
				</label>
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
