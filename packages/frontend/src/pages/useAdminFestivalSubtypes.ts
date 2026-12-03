import type {
	FestivalSummary,
	RegistrationCatalogValue,
} from "@festival/common";
import { createEffect, createSignal } from "solid-js";
import type { FestivalAppController } from "../app/useFestivalAppController.js";
import type {
	createFestivalClassSubtype,
	listFestivalClassSubtypes,
	updateAdminClassSubtype,
} from "../lib/api.js";
import {
	extractApiErrorStatus,
	toFestivalErrorMessage,
} from "./adminFestivalsHelpers.js";

export interface AdminFestivalSubtypesApi {
	listFestivalClassSubtypes: typeof listFestivalClassSubtypes;
	createFestivalClassSubtype: typeof createFestivalClassSubtype;
	updateAdminClassSubtype: typeof updateAdminClassSubtype;
}

export function useAdminFestivalSubtypes(
	getApp: () => FestivalAppController,
	getFestivals: () => FestivalSummary[],
	api: AdminFestivalSubtypesApi,
) {
	const [classSubtypesByFestival, setClassSubtypesByFestival] = createSignal<
		Record<string, RegistrationCatalogValue[]>
	>({});
	const [selectedFestivalSlug, setSelectedFestivalSlug] = createSignal("");
	const [subtypeDraft, setSubtypeDraft] = createSignal("");
	const [requiredSubtypeDraft, setRequiredSubtypeDraft] = createSignal("");
	const [collaborativeDraft, setCollaborativeDraft] = createSignal(false);
	const [editingSubtypeId, setEditingSubtypeId] = createSignal<string | null>(
		null,
	);
	const [editingRequiredSubtypeId, setEditingRequiredSubtypeId] =
		createSignal("");
	const [editingCollaborative, setEditingCollaborative] = createSignal(false);
	const [blockingDraftsSubtype, setBlockingDraftsSubtype] = createSignal<{
		id: string;
		name: string;
	} | null>(null);
	const [subtypeError, setSubtypeError] = createSignal("");
	const [isLoadingSubtypes, setIsLoadingSubtypes] = createSignal(false);
	const [isCreatingSubtype, setIsCreatingSubtype] = createSignal(false);
	const [isUpdatingSubtype, setIsUpdatingSubtype] = createSignal(false);

	const currentSubtypes = () =>
		classSubtypesByFestival()[selectedFestivalSlug()] ?? [];
	const getRequiredSubtypeName = (id: string) =>
		currentSubtypes().find((s) => s.id === id)?.displayName ?? id;

	createEffect(() => {
		const app = getApp();
		const route = app.route();
		const user = app.firebaseUser();
		const festivals = getFestivals();
		if (route.kind !== "org-admin-festivals" || !user || !app.isAdminMember())
			return;
		void (async () => {
			setIsLoadingSubtypes(true);
			setSubtypeError("");
			try {
				const token = await user.getIdToken();
				const entries = await Promise.all(
					festivals.map(async (festival) => {
						const res = await api.listFestivalClassSubtypes(
							token,
							route.slug,
							festival.shortName,
						);
						return [festival.shortName, res.classSubtypes] as const;
					}),
				);
				setClassSubtypesByFestival(Object.fromEntries(entries));
			} catch (reason) {
				setSubtypeError(
					toFestivalErrorMessage(reason, "Class subtypes could not be loaded."),
				);
			} finally {
				setIsLoadingSubtypes(false);
			}
		})();
	});

	function selectFestival(slug: string) {
		setSelectedFestivalSlug(slug);
		setSubtypeError("");
		setSubtypeDraft("");
		setRequiredSubtypeDraft("");
		setCollaborativeDraft(false);
		setEditingSubtypeId(null);
		setBlockingDraftsSubtype(null);
	}

	function startEditing(subtype: RegistrationCatalogValue) {
		setEditingSubtypeId(subtype.id);
		setEditingRequiredSubtypeId(subtype.requiredSubtypeId ?? "");
		setEditingCollaborative(Boolean(subtype.collaborative));
		setBlockingDraftsSubtype(null);
		setSubtypeError("");
	}

	function cancelEditing() {
		setEditingSubtypeId(null);
		setEditingRequiredSubtypeId("");
		setEditingCollaborative(false);
		setBlockingDraftsSubtype(null);
		setSubtypeError("");
	}

	async function saveSubtypePrerequisite(subtypeId: string) {
		const app = getApp();
		const route = app.route();
		const user = app.firebaseUser();
		const festivalSlug = selectedFestivalSlug();
		if (route.kind !== "org-admin-festivals" || !user || !festivalSlug) return;
		setIsUpdatingSubtype(true);
		setSubtypeError("");
		try {
			const response = await api.updateAdminClassSubtype(
				await user.getIdToken(),
				route.slug,
				subtypeId,
				{
					requiredSubtypeId: editingRequiredSubtypeId() || null,
					collaborative: editingCollaborative(),
				},
			);
			setClassSubtypesByFestival((current) => ({
				...current,
				[festivalSlug]: (current[festivalSlug] ?? []).map((item) =>
					item.id === subtypeId ? response.value : item,
				),
			}));
			setEditingSubtypeId(null);
			setBlockingDraftsSubtype(null);
		} catch (reason) {
			if (extractApiErrorStatus(reason) === 409) {
				const subtype = currentSubtypes().find((item) => item.id === subtypeId);
				setBlockingDraftsSubtype({
					id: subtypeId,
					name: subtype?.displayName ?? subtypeId,
				});
			}
			setSubtypeError(
				toFestivalErrorMessage(reason, "Class subtype could not be updated."),
			);
		} finally {
			setIsUpdatingSubtype(false);
		}
	}

	async function createSubtype() {
		const app = getApp();
		const route = app.route();
		const user = app.firebaseUser();
		const festivalSlug = selectedFestivalSlug();
		const displayName = subtypeDraft().trim();
		if (route.kind !== "org-admin-festivals" || !user || !festivalSlug) return;
		if (!displayName) {
			setSubtypeError("Class subtype name is required.");
			return;
		}
		setIsCreatingSubtype(true);
		setSubtypeError("");
		try {
			const response = await api.createFestivalClassSubtype(
				await user.getIdToken(),
				route.slug,
				festivalSlug,
				displayName,
				requiredSubtypeDraft(),
				collaborativeDraft(),
			);
			setClassSubtypesByFestival((current) => ({
				...current,
				[festivalSlug]: [...(current[festivalSlug] ?? []), response.value],
			}));
			setSubtypeDraft("");
			setRequiredSubtypeDraft("");
			setCollaborativeDraft(false);
		} catch (reason) {
			setSubtypeError(
				toFestivalErrorMessage(reason, "Class subtype could not be created."),
			);
		} finally {
			setIsCreatingSubtype(false);
		}
	}

	return {
		classSubtypesByFestival,
		selectedFestivalSlug,
		selectFestival,
		subtypeDraft,
		setSubtypeDraft,
		requiredSubtypeDraft,
		setRequiredSubtypeDraft,
		collaborativeDraft,
		setCollaborativeDraft,
		editingSubtypeId,
		editingRequiredSubtypeId,
		setEditingRequiredSubtypeId,
		editingCollaborative,
		setEditingCollaborative,
		blockingDraftsSubtype,
		setBlockingDraftsSubtype,
		subtypeError,
		isLoadingSubtypes,
		isCreatingSubtype,
		isUpdatingSubtype,
		currentSubtypes,
		getRequiredSubtypeName,
		startEditing,
		cancelEditing,
		saveSubtypePrerequisite,
		createSubtype,
	};
}
