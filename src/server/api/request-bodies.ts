import { Effect, Schema } from "effect";

import { TOP_EVENTS } from "../../event-counts/event-counts.ts";
import { DATE_FROM } from "../../shared/dashboard-ranges.ts";
import { GRID_COLUMNS, MAX_CELL } from "../../shared/tile-layout.ts";
import { Json } from "./json-schema.ts";
import { storable } from "./stored-text.ts";

const MAX_HASH_LENGTH = 128;
const MAX_EVENT_LENGTH = 200;
const MAX_DAYS = 365;
const MAX_HOURS = 24;

const StoredText = Schema.String.check(storable);
export const ShortText = Schema.String.check(Schema.isMaxLength(400), storable);

const Tags = Schema.Array(
  Schema.String.check(Schema.isMaxLength(255), storable),
);

const Cell = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: MAX_CELL }),
);
const Layout = Schema.Struct({ x: Cell, y: Cell, w: Cell, h: Cell });
const Layouts = Schema.Struct({
  sm: Schema.optionalKey(
    Layout.check(
      Schema.makeFilter(
        (sm) =>
          sm.x < GRID_COLUMNS &&
          sm.w >= 1 &&
          sm.x + sm.w <= GRID_COLUMNS &&
          sm.h >= 1,
        {
          message:
            "sm needs x from 0 to 11, w from 1 to 12, x + w ≤ 12, h ≥ 1.",
        },
      ),
    ),
  ),
  xs: Schema.optionalKey(Layout),
});

export const TileUpdate = Schema.Struct({
  id: Schema.Finite,
  layouts: Schema.optionalKey(Layouts),
  color: Schema.optionalKey(Schema.NullOr(StoredText)),
  deleted: Schema.optionalKey(Schema.Boolean),
});

const DATES: readonly unknown[] = Object.values(DATE_FROM);

const isUnset = (value: unknown): boolean =>
  value === null ||
  value === false ||
  value === "" ||
  (typeof value === "object" && Object.keys(value).length === 0);

const Filters = Schema.NullOr(
  Schema.Record(Schema.String, Json).check(
    Schema.makeFilter(
      (filters) =>
        Object.entries(filters).every(
          ([name, value]) =>
            isUnset(value) || (name === "date_from" && DATES.includes(value)),
        ),
      {
        message: `A dashboard's filters can only have a date_from of ${DATES.join(", ")}.`,
      },
    ),
  ),
);

const dashboardFields = {
  name: Schema.optionalKey(ShortText),
  description: Schema.optionalKey(StoredText),
  pinned: Schema.optionalKey(Schema.Boolean),
  filters: Schema.optionalKey(Filters),
};

export const DashboardCreate = Schema.Struct({
  ...dashboardFields,
  use_dashboard: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  duplicate_tiles: Schema.optionalKey(
    Schema.Boolean.check(
      Schema.makeFilter((copiesInsights) => !copiesInsights, {
        message:
          "duplicate_tiles isn't supported: a copy of a dashboard shows the same insights.",
      }),
    ),
  ),
});

export const DashboardUpdate = Schema.Struct({
  ...dashboardFields,
  deleted: Schema.optionalKey(Schema.Boolean),
  delete_insights: Schema.optionalKey(Schema.Boolean),
  tiles: Schema.optionalKey(Schema.Array(TileUpdate)),
});

export const DashboardId = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);
export const DashboardIds = Schema.Array(DashboardId);

export const SavedQuery = Schema.Record(Schema.String, Json).check(storable);
export const StoredQuery = Schema.NullOr(SavedQuery);

export const InsightCreate = Schema.Struct({
  name: Schema.optionalKey(Schema.NullOr(ShortText)),
  description: Schema.optionalKey(Schema.NullOr(ShortText)),
  query: Schema.optionalKey(StoredQuery),
  tags: Schema.optionalKey(Tags),
  favorited: Schema.optionalKey(Schema.Boolean),
  dashboards: Schema.optionalKey(DashboardIds),
});

export const InsightUpdate = Schema.Struct({
  name: Schema.optionalKey(Schema.NullOr(ShortText)),
  description: Schema.optionalKey(Schema.NullOr(ShortText)),
  query: Schema.optionalKey(StoredQuery),
  tags: Schema.optionalKey(Tags),
  favorited: Schema.optionalKey(Schema.Boolean),
  deleted: Schema.optionalKey(Schema.Boolean),
  dashboards: Schema.optionalKey(DashboardIds),
});

export const CreateReleaseRequest = Schema.Struct({
  version: StoredText.annotate({
    description:
      "The release's version, such as a semver string or a build number.",
  }),
  project: StoredText.annotate({
    description: "The name of the app or service the release belongs to.",
  }),
  hash_id: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.check(
        Schema.isMaxLength(MAX_HASH_LENGTH, {
          message: `Hash id length cannot exceed ${MAX_HASH_LENGTH} bytes`,
        }),
        storable,
      ),
    ).annotate({
      description:
        "A hash that identifies the release, such as a Git commit SHA. Generated when left out.",
    }),
  ),
  metadata: Schema.optionalKey(
    Schema.NullOr(
      Schema.Record(Schema.String, Schema.Unknown).check(storable),
    ).annotate({
      description:
        "Any JSON object to store with the release. Null when left out.",
    }),
  ),
});

export const SQL_DATE_FROM = /^(?:all|-[1-9]\d{0,3}[dh])$/u;

export const SqlFilters = Schema.Struct({
  dateRange: Schema.optionalKey(
    Schema.Struct({
      date_from: Schema.optionalKey(
        Schema.NullOr(Schema.String.check(Schema.isPattern(SQL_DATE_FROM))),
      ),
      date_to: Schema.optionalKey(Schema.Null),
      explicitDate: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      daysOfWeek: Schema.optionalKey(Schema.Null),
    }),
  ),
  properties: Schema.optionalKey(
    Schema.Array(Json).check(Schema.isMaxLength(0)),
  ),
  filterTestAccounts: Schema.optionalKey(Schema.Literal(false)),
});
export type SqlFilters = typeof SqlFilters.Type;

const AnyJson = Schema.optionalKey(Json);

const SentSqlFilters = Schema.Struct({
  dateRange: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        date_from: Schema.optionalKey(Schema.NullOr(Schema.String)),
        date_to: Schema.optionalKey(Schema.NullOr(Schema.String)),
        explicitDate: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        daysOfWeek: AnyJson,
      }),
    ),
  ),
  properties: Schema.optionalKey(Schema.NullOr(Schema.Array(Json))),
  filterTestAccounts: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  breakdownFilter: AnyJson,
  compareFilter: AnyJson,
  interval: AnyJson,
});

const sqlQuery = <Kind extends string>(kind: Kind) =>
  Schema.Struct({
    kind: Schema.Literal(kind),
    query: Schema.String,
    limit: Schema.optionalKey(
      Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    ),
    offset: Schema.optionalKey(
      Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    ),
    filters: Schema.optionalKey(Schema.NullOr(SentSqlFilters)),
    values: Schema.optionalKey(
      Schema.NullOr(Schema.Record(Schema.String, Json)),
    ),
    modifiers: Schema.optionalKey(
      Schema.NullOr(Schema.Record(Schema.String, Json)),
    ),
    connectionId: AnyJson,
    executionTarget: AnyJson,
    explain: AnyJson,
    name: AnyJson,
    response: AnyJson,
    sendRawQuery: AnyJson,
    tags: AnyJson,
    variables: AnyJson,
    version: AnyJson,
  });

export const HogQLQuery = Schema.Union([
  sqlQuery("HawkQLQuery"),
  sqlQuery("HogQLQuery"),
]);

export type HogQLQuery = typeof HogQLQuery.Type;

interface Counted {
  readonly trendsFilter: { readonly display: string };
  readonly breakdownFilter?: unknown;
  readonly dateRange: { readonly date_from: string };
  readonly interval: string;
}

export const BREAKDOWN_FITS = Schema.makeFilter(
  ({ trendsFilter, breakdownFilter }: Counted) =>
    (trendsFilter.display === "ActionsBarValue") ===
    (breakdownFilter !== undefined),
  {
    message: "Only ActionsBarValue takes a breakdownFilter, and it needs one.",
  },
);

export const INTERVAL_FITS = Schema.makeFilter(
  ({ dateRange, interval }: Counted) =>
    dateRange.date_from.endsWith("h") === (interval !== "day"),
  { message: "Hours need an interval of hour or minute. Days need day." },
);

export const TrendsQuery = Schema.Struct({
  kind: Schema.Literal("TrendsQuery"),
  series: Schema.Tuple([
    Schema.Struct({
      kind: Schema.Literal("EventsNode"),
      event: Schema.NullOr(
        Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(MAX_EVENT_LENGTH),
        ),
      ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
    }),
  ]),
  dateRange: Schema.Struct({
    date_from: Schema.String.check(
      Schema.makeFilter(
        (from) => {
          const { count, unit } =
            /^-(?<count>[1-9]\d{0,2})(?<unit>[dh])$/u.exec(from)?.groups ?? {};
          return Number(count) <= (unit === "h" ? MAX_HOURS : MAX_DAYS);
        },
        { message: `Use -1d to -${MAX_DAYS}d, or -1h to -${MAX_HOURS}h.` },
      ),
    ),
    explicitDate: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  }),
  interval: Schema.Literals(["day", "hour", "minute"]),
  modifiers: Schema.optionalKey(
    Schema.Struct({
      convertToProjectTimezone: Schema.optionalKey(
        Schema.NullOr(Schema.Boolean),
      ),
    }),
  ),
  trendsFilter: Schema.Struct({
    display: Schema.Literals([
      "ActionsLineGraph",
      "ActionsBarValue",
      "BoldNumber",
    ]),
  }),
  breakdownFilter: Schema.optionalKey(
    Schema.Struct({
      breakdown: Schema.Literal("event"),
      breakdown_type: Schema.Literal("event_metadata"),
      breakdown_limit: Schema.Literal(TOP_EVENTS),
      breakdown_hide_other_aggregation: Schema.Literal(true),
    }),
  ),
}).check(BREAKDOWN_FITS, INTERVAL_FITS);

const NotSet = Schema.optionalKey(Schema.NullOr(Schema.Literal(false)));

export const IssueEventsQuery = Schema.Struct({
  kind: Schema.Literal("ErrorTrackingIssueEventsQuery"),
  issueId: Schema.String,
  onlyWithRecording: NotSet,
  tags: AnyJson,
  version: AnyJson,
  source: Schema.Struct({
    kind: Schema.Literal("EventsQuery"),
    event: Schema.Literal("$exception"),
    select: Schema.NonEmptyArray(
      Schema.Literals(["*", "timestamp", "person", "person_display_name"]),
    ).check(Schema.isMaxLength(4)),
    properties: Schema.optionalKey(
      Schema.NullOr(Schema.Array(Json).check(Schema.isMaxLength(0))),
    ),
    filterTestAccounts: NotSet,
    tags: AnyJson,
    version: AnyJson,
    where: Schema.Tuple([Schema.String]),
    orderBy: Schema.optionalKey(
      Schema.Tuple([Schema.Literal("timestamp DESC")]),
    ),
    after: Schema.optionalKey(Schema.String),
    before: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
    ),
    offset: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    ),
  }),
});

export const EventsQuery = Schema.Struct({
  kind: Schema.Literal("EventsQuery"),
  select: Schema.NonEmptyArray(Schema.String),
  event: Schema.optionalKey(Schema.NullOr(Schema.String)),
  personId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  after: Schema.optionalKey(Schema.NullOr(Schema.String)),
  before: Schema.optionalKey(Schema.NullOr(Schema.String)),
  orderBy: Schema.optionalKey(
    Schema.NullOr(Schema.Tuple([Schema.Literal("timestamp DESC")])),
  ),
  limit: Schema.optionalKey(
    Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
    ),
  ),
  offset: Schema.optionalKey(
    Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  ),
});

const FiltersOverride = Schema.Struct({
  breakdown_filter: AnyJson,
  compareFilter: AnyJson,
  date_from: AnyJson,
  date_to: AnyJson,
  explicitDate: AnyJson,
  filterTestAccounts: AnyJson,
  interval: AnyJson,
  metricFilters: AnyJson,
  metricVariables: AnyJson,
  properties: AnyJson,
});

const REFRESH_MODES = [
  "async",
  "async_except_on_cache_miss",
  "blocking",
  "force_async",
  "force_blocking",
  "force_cache",
  "lazy_async",
] as const;

export const QueryBody = Schema.Struct({
  query: Schema.Union([
    ...HogQLQuery.members,
    TrendsQuery,
    IssueEventsQuery,
    EventsQuery,
  ]),
  filters_override: Schema.optionalKey(Schema.NullOr(FiltersOverride)),
  variables_override: AnyJson,
  async: AnyJson,
  client_query_id: AnyJson,
  limit_context: AnyJson,
  name: AnyJson,
  refresh: Schema.optionalKey(Schema.NullOr(Schema.Literals(REFRESH_MODES))),
});
