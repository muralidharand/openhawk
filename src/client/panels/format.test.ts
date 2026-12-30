import { describe, expect, it } from "vitest";

import {
  compactNumber,
  fullDay,
  fullNumber,
  fullTime,
  isNumberColumn,
  momentText,
  shortDay,
  shortTime,
  formatNumber,
} from "./format.ts";

describe("momentText", () => {
  it("writes a query's times the way the rest of the app does", () => {
    const now = new Date().toISOString();
    expect(momentText(now)).toMatch(/^Today, /u);
    expect(momentText(now.replace("Z", "+00:00"))).toBe(momentText(now));
    expect(momentText("2020-01-15T12:59:40.000000Z")).toContain("2020");
  });

  it.each(["2026-12-22", "2026-12-22 05:59:40", "checkout", "", 5, null])(
    "leaves %j alone",
    (value) => {
      expect(momentText(value)).toBeUndefined();
    },
  );
});

describe("shortDay", () => {
  it("writes a calendar day as month and day", () => {
    expect(shortDay("2026-11-23", "en-US")).toBe("Nov 23");
    expect(shortDay("2027-01-01", "en-US")).toBe("Jan 1");
  });

  it("keeps the same day in every time zone", () => {
    expect(shortDay("2026-03-01", "en-US")).toBe("Mar 1");
  });

  it("follows the reader's locale", () => {
    expect(shortDay("2026-11-23", "de-DE")).toBe("23. Nov.");
  });

  it("leaves values that are not a calendar day as they are", () => {
    expect(shortDay("checkout", "en-US")).toBe("checkout");
    expect(shortDay("2026-11-23 10:00:00", "en-US")).toBe(
      "2026-11-23 10:00:00",
    );
    expect(shortDay("20261123", "en-US")).toBe("20261123");
  });

  it("leaves a day that is not on the calendar as it is", () => {
    expect(shortDay("2026-02-30", "en-US")).toBe("2026-02-30");
    expect(shortDay("2026-13-01", "en-US")).toBe("2026-13-01");
  });
});

describe("fullDay", () => {
  it("keeps the year", () => {
    expect(fullDay("2026-11-23", "en-US")).toBe("Nov 23, 2026");
  });
});

describe("a time in a chart of hours", () => {
  const first = "2026-11-01T05:00:00Z";
  const again = "2026-11-01T06:00:00Z";

  it("is on the project's clock, and tells a repeated hour apart", () => {
    const zone = "America/New_York";
    expect(shortTime(first, "en-US", zone)).toMatch(/^1:00\sAM$/u);
    expect(shortTime(again, "en-US", zone)).toMatch(/^1:00\sAM$/u);
    expect(fullTime(first, "en-US", zone)).toMatch(/^Nov 1, 1:00\sAM EDT$/u);
    expect(fullTime(again, "en-US", zone)).toMatch(/^Nov 1, 1:00\sAM EST$/u);
  });

  it("stays as it was sent in a chart of days", () => {
    expect(shortTime(first, "en-US")).toBe(first);
    expect(shortTime("2026-11-01", "en-US")).toBe("Nov 1");
  });
});

describe("fullNumber", () => {
  it("groups thousands", () => {
    expect(fullNumber(1_234_567, "en-US")).toBe("1,234,567");
  });

  it("keeps every decimal", () => {
    expect(fullNumber(0.0001, "en-US")).toBe("0.0001");
    expect(fullNumber(1969.125, "en-US")).toBe("1,969.125");
  });

  it("writes a number that's too small for its decimals as a power of ten", () => {
    expect(fullNumber(1e-23, "en-US")).toBe("1e-23");
    expect(fullNumber(-1.5e-20, "en-US")).toBe("-1.5e-20");
    expect(fullNumber(0, "en-US")).toBe("0");
  });
});

describe("compactNumber", () => {
  it("shortens thousands and millions", () => {
    expect(compactNumber(8000, "en-US")).toBe("8K");
    expect(compactNumber(60_000, "en-US")).toBe("60K");
    expect(compactNumber(1_500_000, "en-US")).toBe("1.5M");
  });

  it("keeps small numbers whole", () => {
    expect(compactNumber(0, "en-US")).toBe("0");
    expect(compactNumber(950, "en-US")).toBe("950");
  });
});

describe("isNumberColumn", () => {
  it("is true when every value is a number or empty", () => {
    expect(isNumberColumn([158, 1969, null, 0.5])).toBe(true);
  });

  it("is false when a value is text", () => {
    expect(isNumberColumn([158, "1969"])).toBe(false);
    expect(isNumberColumn(["2026-11-23"])).toBe(false);
  });

  it("is false when no value is a number", () => {
    expect(isNumberColumn([])).toBe(false);
    expect(isNumberColumn([null, null])).toBe(false);
  });
});

describe("a chart's number settings", () => {
  it.each([
    [undefined, "1,234.5678"],
    [{ style: "none" }, "1234.5678"],
    [{ style: "none", decimalPlaces: 1 }, "1234.6"],
    [{ style: "number", decimalPlaces: 2 }, "1,234.57"],
    [{ style: "short" }, "1.2K"],
    [{ style: "percent", decimalPlaces: 0 }, "1,235%"],
    [{ prefix: "$", suffix: " USD", decimalPlaces: 0 }, "$1,235 USD"],
  ] as const)("%o shows %s", (formatting, text) => {
    expect(formatNumber(1234.5678, formatting, "en-US")).toBe(text);
  });
});
