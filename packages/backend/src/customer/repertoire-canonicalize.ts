import {
	AppError,
	type CanonicalWork,
	doesClassRequireConcerto,
	type FestivalClassConfiguration,
	isCatalogWorkClassifiedAsConcerto,
	type RegistrationCatalogValue,
	type RepertoirePiece,
} from "@festival/common";
import {
	prevalidateRepertoirePieces,
	resolvePieceCatalogWorks,
	validateAndNormalizeRepertoirePieces,
} from "../checkout/class-checkout-helpers.js";
import type { RepertoireRepository } from "../repertoire/repertoire-repository.js";

export async function validateAndCanonicalizeRepertoirePieces(params: {
	organizationId: string;
	pieces: unknown;
	classConfig: FestivalClassConfiguration;
	subtype: RegistrationCatalogValue | null;
	repertoire?: RepertoireRepository;
}): Promise<RepertoirePiece[]> {
	const { organizationId, pieces, classConfig, subtype, repertoire } = params;
	const prevalidated = prevalidateRepertoirePieces(pieces, classConfig);
	const catalogWorksById = repertoire
		? await resolvePieceCatalogWorks(prevalidated, organizationId, repertoire)
		: undefined;
	const normalized = validateAndNormalizeRepertoirePieces(
		prevalidated,
		classConfig,
		{ subtype, catalogWorksById },
	);
	const requiresConcerto = doesClassRequireConcerto(classConfig, subtype);
	return normalized.map((piece) =>
		canonicalizeCatalogLinkedPiece(
			piece,
			organizationId,
			requiresConcerto,
			catalogWorksById,
		),
	);
}

function canonicalizeCatalogLinkedPiece(
	piece: RepertoirePiece,
	organizationId: string,
	requiresConcerto: boolean,
	catalogWorksById?: ReadonlyMap<string, CanonicalWork | null>,
): RepertoirePiece {
	const workId = piece.catalogWorkId?.trim();
	if (!workId) return piece;
	const work = catalogWorksById?.get(workId);
	if (
		!work?.isActive ||
		(work.organizationId && work.organizationId !== organizationId)
	) {
		throw new AppError(
			"Selected catalog work was not found or is inactive.",
			400,
			"catalog_work_invalid",
		);
	}
	if (requiresConcerto && !isCatalogWorkClassifiedAsConcerto(work)) {
		throw new AppError(
			"The selected catalog work must be an active concerto.",
			400,
			"concerto_catalog_work_required",
		);
	}
	const canonicalTitle = work.displayTitle?.trim() || work.title.trim();
	const canonicalComposer = work.composerName?.trim() || piece.composer.trim();
	return {
		...piece,
		catalogWorkId: workId,
		title: canonicalTitle,
		composer: canonicalComposer,
	};
}
