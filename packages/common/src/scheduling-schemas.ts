import * as v from "valibot";

export const ScheduleAssignmentInputRowSchema = v.object({
	rowNumber: v.pipe(
		v.number("rowNumber must be a number."),
		v.integer("rowNumber must be an integer."),
		v.minValue(1, "rowNumber must be at least 1."),
	),
	registrationId: v.pipe(
		v.string("registrationId must be a string."),
		v.maxLength(200, "registrationId must be 200 characters or less."),
	),
	sectionStart: v.pipe(
		v.string("sectionStart must be a string."),
		v.maxLength(100, "sectionStart must be 100 characters or less."),
	),
	room: v.pipe(
		v.string("room must be a string."),
		v.maxLength(200, "room must be 200 characters or less."),
	),
});

export const CreateScheduleDraftInputSchema = v.object({
	sourceFilename: v.optional(
		v.nullable(
			v.pipe(
				v.string("sourceFilename must be a string."),
				v.maxLength(255, "sourceFilename must be 255 characters or less."),
			),
		),
	),
	idempotencyKey: v.optional(
		v.nullable(
			v.pipe(
				v.string("idempotencyKey must be a string."),
				v.maxLength(200, "idempotencyKey must be 200 characters or less."),
			),
		),
	),
	rows: v.optional(
		v.pipe(
			v.array(ScheduleAssignmentInputRowSchema, "rows must be an array."),
			v.maxLength(250, "At most 250 rows may be submitted per request."),
		),
	),
});

export const AppendScheduleDraftRowsInputSchema = v.object({
	rows: v.pipe(
		v.array(ScheduleAssignmentInputRowSchema, "rows must be an array."),
		v.minLength(1, "At least one row is required."),
		v.maxLength(250, "At most 250 rows may be submitted per request."),
	),
});

export const PublishScheduleDraftInputSchema = v.object({
	idempotencyKey: v.optional(
		v.nullable(
			v.pipe(
				v.string("idempotencyKey must be a string."),
				v.maxLength(200, "idempotencyKey must be 200 characters or less."),
			),
		),
	),
});
