import { Schema, SchemaTransformation } from "effect";
import { HttpApiSchema } from "effect/http-api";

import { SEVERITIES } from "../errors/severity.ts";
import { RESOLVED_UNTIL } from "./issue-fields.ts";
import { Json } from "./json-schema.ts";

export {
  apiError,
  AUTHENTICATED_ERRORS,
  BadRequest,
  Conflict,
  Forbidden,
  MethodNotAllowed,
  ServerError,
  Unavailable,
} from "./api-error-schemas.ts";

const QueryValue = Schema.Union([
  Schema.String,
  Schema.Array(Schema.String),
]).pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform({
      decode: (value) => (typeof value === "string" ? value : (value[0] ?? "")),
      encode: (value) => value,
    }),
  ),
);
export const Query = Schema.optional(QueryValue);

export const Uuid = Schema.String.annotate({ format: "uuid" });
export const DateTimeText = Schema.String.annotate({ format: "date-time" });
export const Uri = Schema.String.annotate({ format: "uri" });

export const JsonObject = Schema.Record(Schema.String, Json);
const Timestamp = DateTimeText;
const NullableTimestamp = Schema.NullOr(DateTimeText);
export const Page = <Item extends Schema.Top>(item: Item) =>
  Schema.Struct({
    next: Schema.NullOr(Uri),
    previous: Schema.NullOr(Uri),
    results: Schema.Array(item),
  });

export const CountedPage = <Item extends Schema.Top>(item: Item) =>
  Schema.Struct({
    count: Schema.Int,
    ...Page(item).fields,
  });

export const Person = Schema.Struct({
  id: Schema.Int,
  uuid: Uuid,
  name: Schema.String,
  distinct_ids: Schema.Array(Schema.String),
  properties: JsonObject,
  created_at: Timestamp,
  last_seen_at: NullableTimestamp,
}).annotate({ identifier: "Person" });

export const ListedPerson = Schema.Struct({
  type: Schema.Literal("person"),
  id: Uuid,
  uuid: Uuid,
  created_at: Timestamp,
  last_seen_at: NullableTimestamp,
  properties: JsonObject,
  is_identified: Schema.Boolean,
  name: Schema.String,
  distinct_ids: Schema.Array(Schema.String),
  matched_recordings: Schema.Array(Json),
  value_at_data_point: Schema.Null,
  matched_fields: Schema.optionalKey(
    Schema.Array(Schema.Literals(["distinct_id", "email", "name", "id"])),
  ),
}).annotate({ identifier: "ListedPerson" });

const { results: listedPersons, ...personLinks } = Page(ListedPerson).fields;

export const PersonPage = Schema.Struct({
  ...personLinks,
  count: Schema.optionalKey(Schema.Int),
  results: listedPersons,
});

// '' is the identity build's proof sentinel (PROOF_ID).
export const isDeletableDistinctId = (value: string): boolean =>
  value.trim() !== "" && !value.includes("\0") && value.isWellFormed();

export const PersonBulkDeleteRequest = Schema.Struct({
  ids: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Person UUIDs to delete (at most 1000).",
    }),
  ),
  distinct_ids: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Distinct IDs whose persons to delete (at most 1000).",
    }),
  ),
  delete_events: Schema.optionalKey(Schema.Boolean),
  delete_recordings: Schema.optionalKey(Schema.Boolean),
  keep_person: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "PersonBulkDeleteRequest" });

export const PersonDeletion = Schema.Struct({
  persons_found: Schema.Int,
  persons_deleted: Schema.Int,
  persons_queued_for_deletion: Schema.Int,
  events_queued_for_deletion: Schema.Boolean,
  recordings_queued_for_deletion: Schema.Boolean,
  deletion_errors: Schema.Array(Json),
});

export const PersonDeletionStatus = Schema.Struct({
  person_uuid: Schema.String,
  created_at: Timestamp,
  status: Schema.String,
  delete_verified_at: NullableTimestamp,
}).annotate({ identifier: "AsyncDeletionStatus" });

export const GroupType = Schema.Struct({
  group_type: Schema.String,
  group_type_index: Schema.Int,
  name_singular: Schema.NullOr(Schema.String),
  name_plural: Schema.NullOr(Schema.String),
  detail_dashboard: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  default_columns: Schema.optionalKey(
    Schema.NullOr(Schema.Array(Schema.String)),
  ),
  created_at: Schema.optionalKey(NullableTimestamp),
}).annotate({ identifier: "GroupType" });

export const Group = Schema.Struct({
  group_type_index: Schema.Int,
  group_key: Schema.String,
  group_properties: Schema.Record(Schema.String, Json).annotate({
    description: "The group's properties.",
  }),
  created_at: Timestamp,
}).annotate({ identifier: "Group" });

export const FoundGroup = Schema.Struct({
  ...Group.fields,
  notebook: Schema.NullOr(Schema.String),
}).annotate({ identifier: "FindGroup" });

const ReleaseSummary = Schema.Struct({
  id: Uuid,
  version: Schema.String,
  project: Schema.String,
  created_at: Timestamp,
});

const IssueTag = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  description: Schema.String,
  color: Schema.NullOr(Schema.String),
  source: Schema.String,
});

export const Issue = Schema.Struct({
  id: Uuid,
  status: Schema.String,
  severity: Schema.NullOr(Schema.Literals(SEVERITIES)).annotate({
    description:
      "low, medium, high or critical, or null when none is set. A new issue takes the event's $issue_severity, or a guess from $exception_level and whether the first exception was handled.",
  }),
  name: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  first_seen: NullableTimestamp,
  assignee: Schema.NullOr(
    Schema.Struct({
      id: Schema.NullOr(Schema.Union([Schema.Int, Schema.String])),
      type: Schema.String,
    }),
  ).annotate({ description: "Always null: OpenHawk doesn't assign issues." }),
  external_issues: Schema.Array(Json),
  cohort: Schema.NullOr(
    Schema.Struct({ id: Schema.Int, name: Schema.String }),
  ).annotate({ description: "Always null: OpenHawk has no cohorts." }),
  tags: Schema.optionalKey(Schema.Array(IssueTag)).annotate({
    description:
      "The enabled tags applied to the issue. PostHog returns it only from issue detail, and only while the project has an enabled tag. OpenHawk has no issue tags, so it never returns it.",
  }),
  resolved_at: NullableTimestamp,
  resolved_until: Schema.NullOr(Schema.Literals(RESOLVED_UNTIL)).annotate({
    description:
      "What reopens the issue while it is resolved; null unless it is resolved. OpenHawk reopens on any new exception for both values.",
  }),
  latest_release: Schema.NullOr(ReleaseSummary).annotate({
    description:
      "Always null: OpenHawk doesn't yet link an issue's exceptions to releases.",
  }),
}).annotate({ identifier: "ErrorTrackingIssue" });

export const IssuePage = Schema.Struct({
  ...CountedPage(Issue).fields,
  count: Schema.Int.annotate({
    description:
      "Every issue whose events are still kept. It includes issues whose events were all erased, which no page shows.",
  }),
});

const EventElement = Schema.Struct({
  event: Schema.NullOr(Schema.String),
  text: Schema.optionalKey(Schema.NullOr(Schema.String)),
  tag_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  attr_class: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  href: Schema.optionalKey(Schema.NullOr(Schema.String)),
  attr_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  nth_child: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  nth_of_type: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  attributes: Schema.optionalKey(Json),
  order: Schema.optionalKey(Schema.NullOr(Schema.Int)),
}).annotate({ identifier: "EventElement" });

const Event = Schema.Struct({
  id: Schema.String,
  distinct_id: Schema.String,
  properties: JsonObject,
  event: Schema.String,
  timestamp: Timestamp,
  person: Schema.NullOr(JsonObject),
  elements: Schema.Array(EventElement),
  elements_chain: Schema.String,
}).annotate({ identifier: "ClickhouseEvent" });

export const EventPage = Schema.Struct({
  next: Schema.NullOr(Uri),
  results: Schema.Array(Event),
}).annotate({ identifier: "PaginatedClickhouseEventList" });

export const IssueMoved = Schema.Struct({
  issue_id: Uuid.annotate({
    description: "Issue the requested fingerprint now belongs to.",
  }),
})
  .annotate({ identifier: "ErrorTrackingIssueRedirectResponse" })
  .pipe(HttpApiSchema.status(308));

export const IssueExists = Schema.Struct({
  exists: Schema.Boolean.annotate({
    description: "Whether the project has recorded any issue at all.",
  }),
}).annotate({ identifier: "ErrorTrackingIssueExistsResponse" });

export const EventsResult = Schema.Struct({
  columns: Schema.Array(Schema.String),
  types: Schema.Array(Schema.String),
  results: Schema.Array(Schema.Array(Json)),
  hogql: Schema.String,
  hasMore: Schema.Boolean,
  limit: Schema.Int,
  offset: Schema.Int,
  nextCursor: Schema.NullOr(Schema.String),
});

export const Release = Schema.Struct({
  id: Uuid,
  hash_id: Schema.String,
  team_id: Schema.Int,
  created_at: Timestamp,
  metadata: Schema.NullOr(Schema.Record(Schema.String, Json)),
  version: Schema.String,
  project: Schema.String,
}).annotate({ identifier: "ErrorTrackingRelease" });

const RecordingPerson = Schema.Struct({
  ...Person.fields,
  id: Schema.NullOr(Schema.Int),
  name: Schema.NullOr(Schema.String),
  properties: Schema.optionalKey(Json),
  created_at: NullableTimestamp,
}).annotate({ identifier: "MinimalPerson" });

const NullableInt = Schema.NullOr(Schema.Int);
const Double = Schema.Number.annotate({ format: "double" }).check(
  Schema.isFinite(),
);

export const Recording = Schema.Struct({
  id: Schema.String,
  distinct_id: Schema.NullOr(Schema.String),
  viewed: Schema.Boolean,
  viewers: Schema.Array(Schema.String),
  recording_duration: Schema.Int,
  start_time: NullableTimestamp,
  end_time: NullableTimestamp,
  active_seconds: NullableInt,
  inactive_seconds: NullableInt,
  click_count: NullableInt,
  keypress_count: NullableInt,
  mouse_activity_count: NullableInt,
  console_log_count: NullableInt,
  console_warn_count: NullableInt,
  console_error_count: NullableInt,
  start_url: Schema.NullOr(Schema.String),
  snapshot_source: Schema.NullOr(Schema.String),
  snapshot_library: Schema.NullOr(Schema.String),
  total_size: NullableInt,
  event_count: NullableInt,
  person: Schema.optionalKey(RecordingPerson),
  retention_period_days: NullableInt,
  expiry_time: NullableTimestamp,
  recording_ttl: NullableInt,
  ongoing: Schema.Boolean,
  activity_score: Schema.NullOr(Double),
  external_references: Schema.Array(Schema.Record(Schema.String, Json)),
  matches_filters: Schema.Boolean,
}).annotate({ identifier: "SessionRecording" });

export const RecordingPage = Schema.Struct({
  results: Schema.Array(Recording),
  has_next: Schema.Boolean,
  version: Schema.Int,
  next_cursor: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Cursor for the next page. Send it back as `after` to load the next page. Absent when the query pages by offset or there is no next page.",
    }),
  ),
}).annotate({ identifier: "SessionRecordingListResponse" });

export const SnapshotSources = Schema.Struct({
  sources: Schema.Array(
    Schema.Struct({
      source: Schema.Literal("blob_v2"),
      start_timestamp: Timestamp,
      end_timestamp: Timestamp,
      blob_key: Schema.String,
    }),
  ),
  sources_version: Schema.String.annotate({
    description:
      "Identifies this list of blocks. Send it as `sources_version` with `start_blob_key` and `end_blob_key` to read blocks only by these positions; a 409 means a late block moved them, so list the sources again.",
  }),
  replay_proxy_token: Schema.Null,
  block_token: Schema.Null,
  block_token_expires_at: Schema.Null,
});

export const SnapshotBlocks = [
  Schema.String.pipe(
    HttpApiSchema.asText({ contentType: "application/jsonl" }),
  ),
  Schema.Uint8Array.pipe(
    HttpApiSchema.asUint8Array({ contentType: "application/octet-stream" }),
  ),
] as const;

export const SqlResult = Schema.Struct({
  columns: Schema.Array(Schema.String),
  types: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  results: Schema.Array(Schema.Array(Json)),
  hasMore: Schema.NullOr(Schema.Boolean),
  limit: Schema.NullOr(Schema.Int),
  offset: Schema.NullOr(Schema.Int),
  query: Schema.String,
  last_refresh: Schema.optionalKey(Timestamp),
});

export const TrendsResult = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      data: Schema.Array(Schema.Finite),
      labels: Schema.optionalKey(Schema.Array(Schema.String)),
      days: Schema.Array(Schema.String),
      count: Schema.Finite,
      aggregated_value: Schema.optionalKey(Schema.Finite),
      label: Schema.String,
      breakdown_value: Schema.optionalKey(Schema.String),
      order: Schema.Int,
      custom_name: Schema.Null,
    }),
  ),
  resolved_date_range: Schema.Struct({
    date_from: Timestamp,
    date_to: Timestamp,
  }),
});

const SymbolSetUpload = Schema.Struct({
  chunk_id: Schema.String,
  release_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  content_hash: Schema.optionalKey(Schema.NullOr(Schema.String)),
  content_length: Schema.optionalKey(
    Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  ),
});

const conflictFields = {
  force: Schema.optionalKey(Schema.Boolean),
  skip_on_conflict: Schema.optionalKey(Schema.Boolean),
};

const uploadIds = {
  upload_attempt_id: Schema.optionalKey(Uuid).annotate({
    description:
      "Accepted for posthog-cli compatibility and ignored: it correlates one upload's start and finish.",
  }),
  upload_run_id: Schema.optionalKey(Uuid).annotate({
    description:
      "Accepted for posthog-cli compatibility and ignored: it is shared by every batch of one CLI run.",
  }),
};

export const SymbolSetsCheck = Schema.Struct({
  symbol_sets: Schema.Array(SymbolSetUpload),
  ...conflictFields,
});

export const SymbolSetsStart = Schema.Struct({
  symbol_sets: Schema.optionalKey(Schema.Array(SymbolSetUpload)),
  ...conflictFields,
  ...uploadIds,
  chunk_ids: Schema.optionalKey(Schema.Array(Schema.String)),
  release_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const SymbolSetsFinish = Schema.Struct({
  ...uploadIds,
  content_hashes: Schema.Record(Schema.String, Schema.String),
});
