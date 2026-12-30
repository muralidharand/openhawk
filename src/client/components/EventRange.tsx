import { Btn } from "@/client/components/optic";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/client/components/ui/select";
import type { EventRange } from "@/client/lib/event-range";
import { rangeText } from "@/client/lib/event-range";

import type { HourSpan } from "../../shared/dashboard-ranges.ts";

interface Picking {
  readonly range: EventRange;
  readonly onPick: (range: EventRange) => void;
}

const labelOf = (range: EventRange | HourSpan) =>
  range === "all" ? "All time" : rangeText(range).replace("the last", "Last");

export const RangeSelect = <Range extends EventRange | HourSpan>({
  range,
  ranges,
  align = "start",
  onPick,
}: {
  readonly range: Range;
  readonly ranges: readonly Range[];
  readonly align?: "start" | "end";
  readonly onPick: (range: Range) => void;
}) => (
  <Select<Range>
    items={ranges.map((value) => ({ value, label: labelOf(value) }))}
    value={range}
    onValueChange={(picked) => {
      if (picked !== null) {
        onPick(picked);
      }
    }}
  >
    <SelectTrigger size="sm" className="w-31" aria-label="Date range">
      <SelectValue />
    </SelectTrigger>
    <SelectContent align={align} alignItemWithTrigger={false}>
      {ranges.map((value) => (
        <SelectItem key={value} value={value}>
          {labelOf(value)}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);

export const ShowRange = ({ range, onPick }: Picking) => (
  <Btn
    size="sm"
    onClick={() => {
      onPick(range);
    }}
  >
    Show {rangeText(range)}
  </Btn>
);
