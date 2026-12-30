import { Effect, Schema } from "effect";

import { SqlFilters } from "../api/request-bodies.ts";
import { runSql } from "../api/sql.ts";
import { hasFiltersPlaceholder } from "../hawkql/filters.ts";
import { fullText, previewText } from "../hawkql/result-text.ts";
import type { ToolBuilder } from "./run.ts";
import { Refused } from "./run.ts";

export const withoutClosing = (query: string): string =>
  query.replace(/(?<!;);+$/u, "").trim();

const dropsFilters = (query: string, filters: SqlFilters | null | undefined) =>
  typeof filters?.dateRange?.date_from === "string"
    ? Effect.try(() => !hasFiltersPlaceholder(query)).pipe(
        Effect.orElseSucceed(() => false),
      )
    : Effect.succeed(false);

export const sqlTools = (tool: ToolBuilder) => ({
  execute_sql: tool.project({
    title: "Execute SQL query",
    description: `Run one read-only HawkQL SELECT over the project's events. Use this for product analytics: trends such as signups per day, funnels, retention and user counts. HawkQL is SQL for your events, with part of PostHog's HogQL. An unsupported function or table is refused by name.

The tables are \`events\` and \`sessions\`. People, groups, error issues and recordings have their own tools and can't be joined to events.

\`events\` has uuid, event, distinct_id, properties, timestamp (event time), created_at (receipt time), $session_id, $window_id, elements_chain, elements_chain_href, person_id and $group_0 to $group_4. Times use the project's timezone. Count people with \`count(DISTINCT person_id)\`. person_id is the person's UUID, as in persons_list. For a deleted person or events without a person profile, filter \`distinct_id\`. Copies with the same uuid and event count once per UTC day of timestamp, so a retry whose timestamp falls on another day counts twice.

Functions include count, countIf, sum, avg, min, max, uniq, argMax, if, multiIf, coalesce, lower, concat, toDate, toStartOfHour, toStartOfDay, toStartOfWeek and toStartOfMonth.

Read a property with \`properties.$current_url\`, \`properties.$set.email\` or \`properties['my-key']\`. A property has its first value's type; values that don't fit are NULL. Through a subquery or WITH, \`properties.x\` is text: select it inside. For any value's text, use \`JSONExtractString(properties, 'my-key')\`. Query event names first.

Give every read of events a \`timestamp\` range, or it may time out.

The result has one JSON array per line: the column names, then each row. NULL is \`null\`; text is always in double quotes. Without a LIMIT a query returns 100 rows, and no SELECT returns more than 500. In a UNION ALL, both apply to each SELECT. An OFFSET without a LIMIT is ignored. The preview holds 40,000 characters: a value over 400 is cut and followed by its length, rows that don't fit are left out, as a last line says. Set \`truncate: false\` for full values and every returned row, up to 1 MiB.`,
    risk: "read",
    unsupported: ["connectionId", "sendRawQuery"],
    input: {
      query: Schema.String.check(Schema.isMinLength(1)).annotate({
        description: "The final SQL query to be executed.",
      }),
      filters: Schema.optionalKey(
        Schema.NullOr(SqlFilters).annotate({
          description:
            "Structured filters applied through the {filters} placeholder, which the query must contain. OpenHawk supports dateRange.date_from as a number of days, such as -30d, or of hours until now, such as -24h.",
        }),
      ),
      truncate: Schema.optionalKey(
        Schema.Boolean.annotate({
          description:
            "Whether to shorten long values and cap the result at a preview. Defaults to true. Set to false when you need every returned row and full values.",
          default: true,
        }),
      ),
      context: Schema.optionalKey(
        Schema.String.annotate({
          description: "Why this query runs. OpenHawk doesn't store it.",
        }),
      ),
    },
    run: ({ query: sent, filters, truncate }, { id, timezone }) =>
      Effect.gen(function* executeQuery() {
        const query = withoutClosing(sent);
        if (yield* dropsFilters(query, filters)) {
          return yield* new Refused({
            message:
              "`filters` would change nothing here, because the query has no {filters} placeholder. Add it, as in `WHERE {filters}`, or leave `filters` out.",
          });
        }
        const result = yield* runSql(
          { projectId: id, timezone },
          {
            query,
            ...(filters === null || filters === undefined ? {} : { filters }),
          },
          "model",
        );
        return truncate === false ? fullText(result) : previewText(result);
      }),
  }),
});
