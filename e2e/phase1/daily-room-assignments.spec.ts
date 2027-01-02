import { randomUUID } from "node:crypto";
import { expect, isExternalTarget, signInAdmin } from "./helpers/fixtures.ts";
import {
	assignmentButton,
	concerto,
	festival,
	firstDay,
	mainRoomHours,
	nextDay,
	openClass,
	openRoomAssignments,
	orgPath,
	previewAndSave,
	roomCapacityRow,
	seedAssignedRooms,
	solo,
	soloRule,
	test,
} from "./helpers/scheduling-capacity-fixture.ts";

test.skip(isExternalTarget(), "Requires the local admin session and catalog fixtures");

test("staff save and clear room-day assignments without double-booking an adjudicator", async ({ page, capacity }) => {
	const classId = capacity.classId(solo);
	await signInAdmin(page);
	await page.goto(`${orgPath}/admin/rooms`);
	await page.getByRole("combobox", { name: "Festival" }).selectOption(festival);
	const suffix = randomUUID().slice(0, 8);
	const [mainHall, recitalHall] = [`Main Hall ${suffix}`, `Recital Hall ${suffix}`];
	for (const room of [mainHall, recitalHall]) {
		await page.getByRole("textbox", { name: "Room name" }).fill(room);
		await page.getByRole("spinbutton", { name: "Grand pianos (optional)" }).fill("1");
		await page.getByRole("button", { name: "Create room" }).click();
		await expect(page.getByText(room, { exact: true })).toBeVisible();
	}
	await page.goto(`${orgPath}/festival/${festival}/admin`);
	await page.getByRole("button", { name: "Room assignments" }).click();
	const adjudicator = `Piano adjudicator ${suffix}`;
	await page.getByRole("button", { name: "Add adjudicator" }).click();
	const rosterEditor = page.getByRole("dialog", { name: "Add adjudicator" });
	await rosterEditor.getByRole("textbox", { name: "Name", exact: true }).fill(adjudicator);
	await rosterEditor.getByRole("checkbox", { name: solo }).check();
	await rosterEditor.getByRole("button", { name: "Save adjudicator" }).click();
	await expect(rosterEditor).toBeHidden();
	const assignmentEditor = page.getByRole("dialog", { name: /Room assignments for/ });
	const judge = assignmentEditor.getByRole("combobox", { name: "Adjudicator" });
	const mainAssignment = assignmentButton(page, mainHall, firstDay, adjudicator);
	const recitalAssignment = assignmentButton(page, recitalHall, nextDay, adjudicator);
	await assignmentButton(page, mainHall, firstDay).click();
	await judge.selectOption({ label: adjudicator });
	await expect(assignmentEditor.getByRole("checkbox", { name: concerto })).toHaveCount(0);
	await assignmentEditor.getByRole("checkbox", { name: solo }).check();
	await assignmentEditor.getByRole("button", { name: "Save assignment" }).click();
	await expect(mainAssignment).toBeVisible();
	await expect(mainAssignment).toBeFocused();
	await assignmentButton(page, recitalHall, firstDay).click();
	await expect(judge.getByRole("option", { name: new RegExp(adjudicator) })).toBeDisabled();
	await page.keyboard.press("Escape");
	await assignmentButton(page, recitalHall, nextDay).click();
	await judge.selectOption({ label: adjudicator });
	await assignmentEditor.getByRole("checkbox", { name: solo }).check();
	await assignmentEditor.getByRole("button", { name: "Save assignment" }).click();
	await expect(recitalAssignment).toBeVisible();
	await expect(roomCapacityRow(page, mainHall, firstDay).getByText("Enter room hours", { exact: false })).toBeVisible();
	await page.reload();
	await expect(page.getByRole("combobox", { name: "Class", exact: true }).locator(`option[value="${classId}"]`)).toHaveCount(1);
	await mainAssignment.click();
	await expect(assignmentEditor.getByRole("checkbox", { name: solo })).toBeChecked();
	await assignmentEditor.getByRole("button", { name: "Clear assignment" }).click();
	await expect(assignmentButton(page, mainHall, firstDay)).toBeVisible();
	await expect(assignmentButton(page, mainHall, firstDay)).toBeFocused();
	await expect(recitalAssignment).toBeVisible();
});

test("staff preview and save class section limits without changing published performance minutes", async ({ page, capacity }) => {
	await openRoomAssignments(page);
	const soloId = capacity.classId(solo);
	const effectiveSoloRow = page.getByRole("table", { name: "Effective class rules" }).getByRole("row").filter({ hasText: solo });
	const publishedMinutes = await effectiveSoloRow.getByRole("cell").first().innerText();
	expect(publishedMinutes).toMatch(/^\d+(?:\.\d+)?$/);
	await openClass(page, soloId);
	const classEditor = page.getByRole("dialog", { name: solo, exact: true });
	const classCode = classEditor.getByLabel("Scheduling class code");
	const playingMinutes = classEditor.getByLabel("Playing minutes per entry");
	const oralMinutes = classEditor.getByLabel("Oral adjudication minutes per entry");
	const saveClass = classEditor.getByRole("button", { name: "Save class requirements" });
	const preview = classEditor.getByRole("button", { name: "Preview capacity" });
	const previewHeading = classEditor.getByRole("heading", { name: "Capacity preview" });
	await classCode.fill("PS.8-9");
	await expect(playingMinutes).toHaveValue("6");
	await playingMinutes.fill("9");
	await oralMinutes.fill("7");
	await classEditor.getByLabel("Required piano type").selectOption("grand");
	await classEditor.getByLabel("Other instrument and room requirements").fill("Music stand");
	await expect(saveClass).toHaveCount(0);
	await preview.click();
	const previewSoloRow = classEditor.getByRole("table", { name: "Effective class rules" }).getByRole("row").filter({ hasText: solo });
	await expect(previewSoloRow).toContainText("2–4");
	await expect(previewSoloRow).toContainText("Default");
	await expect(previewSoloRow).toContainText("Up to 2 sections");
	await classEditor.getByRole("button", { name: "Back to edit" }).click();
	await playingMinutes.fill("11");
	const minSectionSize = classEditor.getByLabel("Minimum entries per section");
	const maxSectionSize = classEditor.getByLabel("Maximum entries per section");
	const override = classEditor.getByRole("checkbox", { name: "Override default section limits" });
	await expect(minSectionSize).toHaveValue("2");
	await expect(maxSectionSize).toHaveValue("3");
	await override.check();
	await minSectionSize.fill("");
	await expect(maxSectionSize).toHaveAttribute("min", "2");
	await maxSectionSize.fill("5");
	await expect(minSectionSize).toHaveValue("");
	expect(await minSectionSize.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
	await preview.click();
	await expect(previewHeading).toHaveCount(0);
	await override.uncheck();
	await expect(minSectionSize).toHaveValue("2");
	await expect(maxSectionSize).toHaveValue("3");
	await override.check();
	await maxSectionSize.fill("");
	await expect(minSectionSize).toHaveAttribute("max", "3");
	await minSectionSize.fill("3");
	await expect(maxSectionSize).toHaveValue("");
	expect(await maxSectionSize.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
	await preview.click();
	await expect(previewHeading).toHaveCount(0);
	await maxSectionSize.fill("5");
	await playingMinutes.fill("9");
	await classEditor.getByLabel("Placement group size").selectOption("limit");
	await classEditor.getByLabel("Maximum sections per placement group").fill("3");
	await expect(minSectionSize).toHaveValue("3");
	await expect(maxSectionSize).toHaveValue("5");
	await expect(saveClass).toHaveCount(0);
	await preview.click();
	await expect(previewSoloRow).toContainText("3–5");
	await expect(previewSoloRow).toContainText("Override");
	await expect(previewSoloRow).toContainText("Up to 3 sections");
	await expect(previewSoloRow.getByRole("cell").first()).toHaveText(publishedMinutes);
	await saveClass.click();
	await expect(classEditor).toBeHidden();
	await expect(effectiveSoloRow).toContainText("3–5");
	await expect(effectiveSoloRow.getByRole("cell").first()).toHaveText(publishedMinutes);
	await openClass(page, soloId);
	await classCode.press("End");
	await classCode.press("Space");
	await expect(playingMinutes).toHaveValue("9");
	await expect(oralMinutes).toHaveValue("7");
	await classCode.clear();
	await classCode.pressSequentially("ps.8-9 ");
	await expect(playingMinutes).toHaveValue("9");
	await expect(oralMinutes).toHaveValue("7");
	await expect(minSectionSize).toHaveValue("3");
	await expect(maxSectionSize).toHaveValue("5");
	await previewAndSave(classEditor, "Save class requirements");
	await page.reload();
	await openClass(page, soloId);
	await expect(classCode).toHaveValue("PS.8-9");
	await expect(playingMinutes).toHaveValue("9");
	await expect(oralMinutes).toHaveValue("7");
	await expect(minSectionSize).toHaveValue("3");
	await expect(maxSectionSize).toHaveValue("5");
	await expect(classEditor.getByLabel("Maximum sections per placement group")).toHaveValue("3");
	await classCode.fill("PS.10-11");
	await expect(playingMinutes).toHaveValue("8");
	await expect(oralMinutes).toHaveValue("6");
	await classEditor.getByRole("button", { name: "Cancel" }).click();
});

test("staff preview room hours and timed adjudicator windows and save equipment verification", async ({ page, request, capacity }) => {
	const soloId = capacity.classId(solo);
	const { main, adjudicator } = await seedAssignedRooms(request, soloId);
	await capacity.save({ classRules: [soloRule(soloId)], roomDays: [] });
	await openRoomAssignments(page);
	const row = roomCapacityRow(page, main.name, firstDay);
	const editCapacity = row.getByRole("button", { name: /Edit hours and equipment/ });
	const editor = page.getByRole("dialog", { name: `${main.name} · ${firstDay}` });
	await editCapacity.click();
	await editor.getByLabel("Day type").selectOption("half");
	const fillInterval = async (groupName: string, start: string, end: string) => {
		const group = editor.getByRole("group", { name: groupName, exact: true });
		await group.getByLabel("Start time").fill(start);
		await group.getByLabel("End time").fill(end);
	};
	await fillInterval("Open hours", "09:00", "13:00");
	const reservation = editor.getByRole("group", { name: "Break (10 minutes)" });
	await reservation.getByLabel("Earliest start").fill("10:00");
	await reservation.getByLabel("Latest start").fill("10:10");
	const overrideWindows = editor.getByRole("checkbox", { name: "Override daily assignment with timed adjudicator windows" });
	await overrideWindows.check();
	const window = editor.getByRole("group", { name: "Adjudicator window 1" });
	await expect(window.getByRole("combobox", { name: "Adjudicator" })).toHaveValue(await window.getByRole("combobox", { name: "Adjudicator" }).getByRole("option", { name: adjudicator }).getAttribute("value") ?? "");
	await expect(window.getByRole("checkbox", { name: solo })).toBeChecked();
	await expect(window.getByRole("checkbox", { name: concerto })).toHaveCount(0);
	await editor.getByRole("button", { name: "Add adjudicator window" }).click();
	await window.getByRole("group", { name: "Availability" }).getByLabel("End time").fill("12:00");
	const secondWindow = editor.getByRole("group", { name: "Adjudicator window 2" });
	await secondWindow.getByRole("combobox", { name: "Adjudicator" }).selectOption({ label: adjudicator });
	await secondWindow.getByRole("group", { name: "Availability" }).getByLabel("Start time").fill("12:00");
	await secondWindow.getByRole("group", { name: "Availability" }).getByLabel("End time").fill("13:00");
	await secondWindow.getByRole("checkbox", { name: solo }).check();
	await editor.getByRole("button", { name: "Add unavailable interval" }).click();
	await fillInterval("Unavailable interval 1", "11:00", "11:15");
	const verification = editor.getByRole("checkbox", { name: `Verify equipment for ${solo}` });
	await expect(editor.getByText("Recorded pianos: 1 grand.")).toBeVisible();
	await expect(editor.getByText("Music stand", { exact: false })).toBeVisible();
	await expect(verification).not.toBeChecked();
	await editor.getByRole("button", { name: "Preview capacity" }).click();
	const previewRow = editor.getByRole("table", { name: "Daily room capacity" }).getByRole("row").filter({ hasText: main.name }).filter({ hasText: firstDay });
	await expect(previewRow.getByRole("cell", { name: "215", exact: true })).toBeVisible();
	await expect(previewRow).toContainText("12:00–13:00");
	await expect(previewRow).toContainText(solo);
	await editor.getByRole("button", { name: "Save hours and equipment" }).click();
	await expect(editor).toBeHidden();
	await expect(editCapacity).toBeFocused();
	await expect(row.getByRole("cell", { name: "215", exact: true })).toBeVisible();
	await expect(row.getByText("09:00–13:00", { exact: false })).toBeVisible();
	await editCapacity.click();
	await expect(verification).not.toBeChecked();
	await verification.check();
	await previewAndSave(editor, "Save hours and equipment");
	await page.reload();
	await expect(row.getByRole("cell", { name: "215", exact: true })).toBeVisible();
	await editCapacity.click();
	await expect(verification).toBeChecked();
	await expect(secondWindow).toBeVisible();
	await overrideWindows.uncheck();
	await previewAndSave(editor, "Save hours and equipment");
	await expect(editCapacity).toBeFocused();
});

test("staff edit festival default hours and switch individual room-days to and from defaults", async ({ page, request, capacity }) => {
	const soloId = capacity.classId(solo);
	const { main, recital, adjudicator } = await seedAssignedRooms(request, soloId);
	await capacity.save({ classRules: [soloRule(soloId)], roomDays: [mainRoomHours(main.id)] });
	await openRoomAssignments(page);
	const mainRow = roomCapacityRow(page, main.name, firstDay);
	const inheritedRow = roomCapacityRow(page, recital.name, nextDay);
	const mainAssignment = assignmentButton(page, main.name, firstDay, adjudicator);
	const recitalAssignment = assignmentButton(page, recital.name, nextDay, adjudicator);
	const defaultEditor = page.getByRole("dialog", { name: "Festival default daily hours" });
	await page.getByRole("button", { name: "Edit festival default hours" }).click();
	await defaultEditor.getByLabel("Day type").selectOption("half");
	const defaultHours = defaultEditor.getByRole("group", { name: "Open hours" });
	await defaultHours.getByLabel("Start time").fill("08:00");
	await defaultHours.getByLabel("End time").fill("12:00");
	const defaultBreak = defaultEditor.getByRole("group", { name: "Break (10 minutes)" });
	await defaultBreak.getByLabel("Earliest start").fill("10:00");
	await defaultBreak.getByLabel("Latest start").fill("10:10");
	await previewAndSave(defaultEditor, "Save default hours");
	await expect(inheritedRow.getByText("Festival default", { exact: false })).toBeVisible();
	await expect(inheritedRow.getByText("08:00–12:00", { exact: false })).toBeVisible();
	await expect(mainRow.getByText("Room-day override", { exact: false })).toBeVisible();
	await expect(mainRow.getByText("09:00–13:00", { exact: false })).toBeVisible();
	await expect(recitalAssignment).toContainText("08:00–12:00 · Festival default");
	await expect(mainAssignment).toContainText("09:00–13:00 · Room-day override");
	const inheritedEditor = page.getByRole("dialog", { name: `${recital.name} · ${nextDay}` });
	const assignmentEditor = page.getByRole("dialog", { name: /Room assignments for/ });
	await recitalAssignment.click();
	const editDailyHours = assignmentEditor.getByRole("button", { name: "Edit daily hours" });
	await editDailyHours.click();
	const useDefault = inheritedEditor.getByRole("checkbox", { name: "Use festival default hours" });
	const startTime = inheritedEditor.getByRole("group", { name: "Open hours" }).getByLabel("Start time");
	await expect(useDefault).toBeChecked();
	await useDefault.uncheck();
	await startTime.fill("09:00");
	await previewAndSave(inheritedEditor, "Save hours and equipment");
	await expect(assignmentEditor.getByText("09:00–12:00 · Room-day override")).toBeVisible();
	await expect(editDailyHours).toBeFocused();
	await editDailyHours.click();
	await startTime.fill("");
	await useDefault.check();
	await previewAndSave(inheritedEditor, "Save hours and equipment");
	await assignmentEditor.getByRole("button", { name: "Cancel" }).click();
	await expect(inheritedRow.getByText("Festival default", { exact: false })).toBeVisible();
});

test("staff preview, cancel and save scheduling date ranges while preserving room-day settings", async ({ page, request, capacity }) => {
	const soloId = capacity.classId(solo);
	const { main, adjudicator } = await seedAssignedRooms(request, soloId);
	await capacity.save({
		classRules: [soloRule(soloId)], roomDays: [mainRoomHours(main.id)],
		wednesdayDeadline: nextDay,
	});
	await openRoomAssignments(page);
	const row = roomCapacityRow(page, main.name, firstDay);
	const mainAssignment = assignmentButton(page, main.name, firstDay, adjudicator);
	const revision = page.getByText(/^Configuration revision \d+$/);
	const previousRevision = await revision.innerText();
	expect(previousRevision).toMatch(/^Configuration revision \d+$/);
	const editDates = page.getByRole("button", { name: "Edit scheduling dates and gaps" });
	const datesEditor = page.getByRole("dialog", { name: "Festival scheduling dates" });
	await editDates.click();
	const start = datesEditor.getByLabel("Scheduling start date");
	const end = datesEditor.getByLabel("Scheduling end date");
	const deadline = datesEditor.getByLabel("Wednesday deadline");
	const savedStart = await start.inputValue();
	const savedEnd = await end.inputValue();
	await expect(deadline).toHaveValue(nextDay);
	await end.fill("");
	await expect(deadline).toHaveValue(nextDay);
	await expect(deadline).toHaveAttribute("aria-invalid", "true");
	await expect(deadline.locator("option:checked")).toHaveText(`${nextDay} (unavailable)`);
	await end.fill(savedEnd);
	await expect(deadline).toHaveValue(nextDay);
	await expect(deadline).toHaveAttribute("aria-invalid", "false");
	await start.fill("2026-11-12");
	await end.fill(firstDay);
	await expect(deadline).toHaveValue(nextDay);
	await expect(deadline).toHaveAttribute("aria-invalid", "true");
	await start.fill(savedStart);
	await end.fill(savedEnd);
	await expect(deadline).toHaveValue(nextDay);
	await expect(deadline.locator("option:checked")).toHaveText(nextDay);
	await start.fill("2026-11-12");
	await expect(deadline).toHaveAttribute("aria-invalid", "true");
	await deadline.selectOption("");
	await expect(deadline).toHaveAttribute("aria-invalid", "false");
	await expect(deadline.locator("option:checked")).toContainText("2026-11-18");
	await start.fill(savedStart);
	await deadline.selectOption(nextDay);
	const narrowDates = async () => {
		await start.fill(nextDay);
		await end.fill(nextDay);
		await deadline.selectOption(nextDay);
	};
	await narrowDates();
	await datesEditor.getByRole("button", { name: "Preview capacity" }).click();
	await expect(datesEditor.getByRole("table", { name: "Daily room capacity" }).getByRole("row").filter({ hasText: firstDay })).toHaveCount(0);
	await datesEditor.getByRole("button", { name: "Cancel" }).click();
	await expect(revision).toHaveText(previousRevision);
	await expect(row).toBeVisible();
	await editDates.click();
	await expect(start).toHaveValue(savedStart);
	await expect(end).toHaveValue(savedEnd);
	await expect(deadline).toHaveValue(nextDay);
	await narrowDates();
	await datesEditor.getByLabel("Accompanist gap (minutes)").fill("8");
	await datesEditor.getByLabel("Transition and staff form gap (minutes)").fill("9");
	await previewAndSave(datesEditor, "Save scheduling dates");
	await expect(row).toHaveCount(0);
	await expect(mainAssignment).toHaveCount(0);
	await editDates.click();
	await expect(datesEditor.getByLabel("Accompanist gap (minutes)")).toHaveValue("8");
	await expect(datesEditor.getByLabel("Transition and staff form gap (minutes)")).toHaveValue("9");
	await datesEditor.getByRole("button", { name: "Use all festival dates" }).click();
	await expect(deadline).toHaveValue(nextDay);
	await previewAndSave(datesEditor, "Save scheduling dates");
	await expect(row.getByText("09:00–13:00", { exact: false })).toBeVisible();
	await expect(mainAssignment).toBeVisible();
});

test("staff keep scheduling dates scoped when capacity loading fails", async ({ page, request, capacity }) => {
	const soloId = capacity.classId(solo);
	const { main, recital, adjudicator } = await seedAssignedRooms(request, soloId);
	await capacity.save({
		festivalDates: { startDate: firstDay, endDate: firstDay },
		classRules: [soloRule(soloId)],
		roomDays: [],
	});
	await page.addInitScript(() => {
		let failCapacity = true;
		window.addEventListener("e2e-capacity-fail", () => { failCapacity = true; });
		window.addEventListener("e2e-capacity-recover", () => { failCapacity = false; });
		const originalFetch = window.fetch.bind(window);
		window.fetch = (input, init) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			const method = init?.method ?? (input instanceof Request ? input.method : "GET");
			if (failCapacity && method.toUpperCase() === "GET" && url.endsWith("/daily-room-assignments/capacity")) {
				return Promise.reject(new TypeError("Simulated capacity request failure"));
			}
			return originalFetch(input, init);
		};
	});
	await openRoomAssignments(page);
	const grid = page.getByRole("table", { name: "Daily room assignments" });
	const summary = page.getByRole("region", { name: "Scheduling summary" });
	const coverage = summary.locator(".room-assignment-summary-card")
		.filter({ has: page.getByText("Daily assignment coverage", { exact: true }) })
		.locator(".room-assignment-summary-value");
	const roomDays = summary.locator(".room-assignment-summary-card")
		.filter({ has: page.getByText("Room-days", { exact: true }) })
		.locator(".room-assignment-summary-value");
	const retry = summary.getByRole("button", { name: "Retry minutes" });
	const included = assignmentButton(page, main.name, firstDay, adjudicator);
	const excluded = assignmentButton(page, recital.name, nextDay, adjudicator);
	await expect(retry).toBeVisible();
	await expect(coverage).toHaveText("Unavailable");
	await expect(roomDays).toHaveText("Unavailable");
	await expect(grid).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Add adjudicator" })).toBeEnabled();

	await page.evaluate(() => window.dispatchEvent(new Event("e2e-capacity-recover")));
	await retry.click();
	await expect(grid).toBeVisible();
	await expect(included).toBeEnabled();
	await expect(excluded).toHaveCount(0);
	await expect(grid.getByRole("columnheader")).toHaveText(["Room", firstDay]);
	const savedCoverage = await coverage.innerText();
	const savedRoomDays = await roomDays.innerText();
	const roomCount = await grid.locator("tbody tr").count();
	const assignedCount = await grid.getByRole("button", { name: /^Edit / }).count();
	expect(roomCount).toBeGreaterThan(0);
	expect(assignedCount).toBeGreaterThan(0);
	expect(savedRoomDays).toBe(String(roomCount));
	expect(savedCoverage).toBe(`${assignedCount} / ${roomCount} (${Math.round((assignedCount / roomCount) * 100)}%)`);

	await page.evaluate(() => window.dispatchEvent(new Event("e2e-capacity-fail")));
	await page.getByRole("button", { name: "Add adjudicator" }).click();
	const editor = page.getByRole("dialog", { name: "Add adjudicator" });
	await editor.getByRole("textbox", { name: "Name", exact: true }).fill(`Capacity retry ${randomUUID().slice(0, 8)}`);
	await editor.getByRole("checkbox", { name: solo }).check();
	await editor.getByRole("button", { name: "Save adjudicator" }).click();
	await expect(editor).toBeHidden();
	await expect(retry).toBeVisible();
	await expect(grid).toBeVisible();
	await expect(included).toBeEnabled();
	await expect(excluded).toHaveCount(0);
	await expect(grid.getByRole("columnheader")).toHaveText(["Room", firstDay]);
	await expect(coverage).toHaveText(savedCoverage);
	await expect(roomDays).toHaveText(savedRoomDays);

	await page.evaluate(() => window.dispatchEvent(new Event("e2e-capacity-recover")));
	await retry.click();
	await expect(retry).toHaveCount(0);
	await expect(included).toBeEnabled();
	await expect(excluded).toHaveCount(0);
	await expect(grid.getByRole("columnheader")).toHaveText(["Room", firstDay]);
	await expect(coverage).toHaveText(savedCoverage);
});

test("staff save and clear independent class finish date limits", async ({ page, capacity }) => {
	await openRoomAssignments(page);
	const concertoId = capacity.classId(concerto);
	const editor = page.getByRole("dialog", { name: concerto, exact: true });
	const earliestFinish = editor.getByLabel("Earliest finish date");
	const latestFinish = editor.getByLabel("Latest finish date");
	await openClass(page, concertoId);
	await editor.getByLabel("Scheduling class code").fill("PC.16-17");
	await expect(latestFinish).toHaveValue(nextDay);
	await earliestFinish.fill(nextDay);
	const thursday = "2026-11-12";
	await latestFinish.fill(thursday);
	await expect(editor.getByText(/confirmed entries require at least/)).toBeVisible();
	const split = editor.getByRole("checkbox", { name: "Allow this Concerto class to span Tuesday and Wednesday" });
	await split.check();
	await previewAndSave(editor, "Save class requirements");
	await expect(page.getByRole("table", { name: "Effective class rules" }).getByRole("row").filter({ hasText: concerto })).toContainText("PC.16-17");
	await page.reload();
	await openClass(page, concertoId);
	await expect(earliestFinish).toHaveValue(nextDay);
	await expect(latestFinish).toHaveValue(thursday);
	await expect(split).toBeChecked();
	await latestFinish.fill("");
	await previewAndSave(editor, "Save class requirements");
	await page.reload();
	await openClass(page, concertoId);
	await expect(earliestFinish).toHaveValue(nextDay);
	await expect(latestFinish).toHaveValue("");
	await editor.getByRole("button", { name: "Cancel" }).click();
});

test("staff receive a conflict when saving a preview from a stale revision", async ({ page, capacity }) => {
	const soloId = capacity.classId(solo);
	await capacity.save({ classRules: [soloRule(soloId)], roomDays: [] });
	await openRoomAssignments(page);
	const editor = page.getByRole("dialog", { name: solo, exact: true });
	const stalePage = await page.context().newPage();
	try {
		await openRoomAssignments(stalePage);
		const staleEditor = stalePage.getByRole("dialog", { name: solo, exact: true });
		await openClass(stalePage, soloId);
		await staleEditor.getByLabel("Oral adjudication minutes per entry").fill("12");
		await staleEditor.getByRole("button", { name: "Preview capacity" }).click();
		await expect(staleEditor.getByRole("heading", { name: "Capacity preview" })).toBeVisible();
		await openClass(page, soloId);
		await editor.getByLabel("Oral adjudication minutes per entry").fill("11");
		await previewAndSave(editor, "Save class requirements");
		await staleEditor.getByRole("button", { name: "Save class requirements" }).click();
		await expect(staleEditor.getByRole("alert")).toContainText("Capacity settings changed");
		await staleEditor.getByRole("button", { name: "Close" }).click();
		await openClass(stalePage, soloId);
		await expect(staleEditor.getByLabel("Oral adjudication minutes per entry")).toHaveValue("11");
		await staleEditor.getByRole("button", { name: "Preview capacity" }).click();
		await expect(staleEditor.getByRole("heading", { name: "Capacity preview" })).toBeVisible();
		await staleEditor.getByRole("button", { name: "Cancel" }).click();
	} finally {
		await stalePage.close();
	}
});
