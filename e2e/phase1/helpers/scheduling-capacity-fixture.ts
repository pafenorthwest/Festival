import { randomUUID } from "node:crypto";
import type {
	Room,
	SchedulingAdjudicatorDto,
	SchedulingCapacityConfig,
	SchedulingCapacityResponse,
} from "@festival/common";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { mintE2eStaffJwt } from "./firebase-emulator-mock.js";
import { expect, signInAdmin, test as phase1Test } from "./fixtures.ts";

export const orgPath = "/org/pafe-northwest";
export const festival = "spring-2026";
export const solo = "Junior Piano Solo (Ages 8-11)";
export const concerto = "Senior Piano Concerto (Ages 12-18)";
export const firstDay = "2026-11-10";
export const nextDay = "2026-11-11";
const festivalApi = `/api/organizations/pafe-northwest/admin/festivals/${festival}`;
const assignmentsApi = `${festivalApi}/daily-room-assignments`;
const capacityApi = `${assignmentsApi}/capacity`;

function headers() {
	return { Authorization: `Bearer ${mintE2eStaffJwt()}` };
}

async function getCapacity(request: APIRequestContext) {
	const response = await request.get(capacityApi, { headers: headers() });
	await expect(response).toBeOK();
	return (await response.json()) as SchedulingCapacityResponse;
}

async function saveConfig(
	request: APIRequestContext,
	config: SchedulingCapacityConfig,
) {
	const { revision } = await getCapacity(request);
	const response = await request.put(capacityApi, {
		headers: headers(),
		data: { expectedRevision: revision, config },
	});
	await expect(response).toBeOK();
}

type CapacityFixture = {
	save(config: SchedulingCapacityConfig): Promise<void>;
	classId(name: string): string;
};

export const test = phase1Test.extend<{ capacity: CapacityFixture }>({
	capacity: async ({ request }, use) => {
		const original = await getCapacity(request);
		// The local E2E server persists revisions across tests and retries.
		// Each test starts with empty settings and restores the shared configuration.
		await saveConfig(request, { classRules: [], roomDays: [] });
		try {
			await use({
				save: (config) => saveConfig(request, config),
				classId: (name) => {
					const item = original.classes.find(({ displayName }) => displayName === name);
					if (!item) throw new Error(`Missing scheduling class: ${name}`);
					return item.id;
				},
			});
		} finally {
			await saveConfig(request, original.config);
		}
	},
});

export function soloRule(classId: string): SchedulingCapacityConfig["classRules"][number] {
	return {
		classId,
		code: "PS.8-9",
		playingMinutes: 9,
		oralMinutes: 7,
		sectionLimits: { min: 3, max: 5 },
		requiredPianoType: "grand",
		minimumPianoCount: 1,
		otherEquipment: "Music stand",
		allowTueWedSplit: false,
	};
}

export function mainRoomHours(roomId: string): SchedulingCapacityConfig["roomDays"][number] {
	return {
		date: firstDay,
		roomId,
		startTime: "09:00",
		endTime: "13:00",
		dayType: "half",
		lunch: null,
		breaks: [{ startTime: "10:00", endTime: "10:10" }],
		blockedIntervals: [{ startTime: "11:00", endTime: "11:15" }],
		verifications: [],
	};
}

export async function seedAssignedRooms(request: APIRequestContext, classId: string) {
	const suffix = randomUUID().slice(0, 8);
	const [main, recital] = await Promise.all(
		[`Main Hall ${suffix}`, `Recital Hall ${suffix}`].map(async (name) => {
			const response = await request.post(`${festivalApi}/rooms`, {
				headers: headers(),
				data: { name, pianoConfigurations: [{ pianoType: "grand", count: 1 }] },
			});
			await expect(response).toBeOK();
			return (await response.json()) as Room;
		}),
	);
	const adjudicator = `Piano adjudicator ${suffix}`;
	const judgeResponse = await request.post(`${assignmentsApi}/adjudicators`, {
		headers: headers(),
		data: { name: adjudicator, qualifiedClassIds: [classId] },
	});
	await expect(judgeResponse).toBeOK();
	const judge: SchedulingAdjudicatorDto = await judgeResponse.json();
	for (const [room, date] of [[main, firstDay], [recital, nextDay]] as const) {
		const response = await request.put(`${assignmentsApi}/${date}/${room.id}`, {
			headers: headers(),
			data: { adjudicatorId: judge.id, classIds: [classId] },
		});
		await expect(response).toBeOK();
	}
	return { main, recital, adjudicator };
}

export async function openRoomAssignments(page: Page) {
	await signInAdmin(page);
	await page.goto(`${orgPath}/festival/${festival}/admin`);
	await page.getByRole("button", { name: "Room assignments" }).click();
}

export async function openClass(page: Page, classId: string) {
	await page.getByRole("combobox", { name: "Class", exact: true }).selectOption(classId);
	await page.getByRole("button", { name: "Edit class requirements" }).click();
}

export function assignmentButton(page: Page, room: string, date: string, adjudicator?: string) {
	return page.getByRole("button", {
		name: adjudicator ? `Edit ${room} on ${date}: ${adjudicator}` : `Assign ${room} on ${date}`,
		exact: true,
	});
}

export function roomCapacityRow(page: Page, room: string, date: string) {
	return page.getByRole("table", { name: "Daily room capacity" }).getByRole("row")
		.filter({ hasText: room }).filter({ hasText: date });
}

export async function previewAndSave(editor: Locator, saveLabel: string) {
	await editor.getByRole("button", { name: "Preview capacity" }).click();
	await expect(editor.getByRole("heading", { name: "Capacity preview" })).toBeVisible();
	await editor.getByRole("button", { name: saveLabel }).click();
	await expect(editor).toBeHidden();
}
