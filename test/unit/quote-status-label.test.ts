import { describe, expect, it } from "vitest";
import { formatQuoteStatusLabel } from "@/lib/quotes/status-label";

describe("formatQuoteStatusLabel", () => {
  it("SENT renders as Issued", () => {
    expect(formatQuoteStatusLabel("SENT")).toBe("Issued");
  });

  it("every other QuoteStatus falls back to the generic formatter", () => {
    expect(formatQuoteStatusLabel("DRAFT")).toBe("Draft");
    expect(formatQuoteStatusLabel("APPROVED")).toBe("Approved");
    expect(formatQuoteStatusLabel("DECLINED")).toBe("Declined");
  });

  it("an unrelated status value is unaffected (no accidental collision)", () => {
    expect(formatQuoteStatusLabel("IN_PROGRESS")).toBe("In Progress");
  });

  // F1.2D.2 follow-up — accepts a plain string (not narrowed to
  // QuoteStatusValue) on purpose, so it stays safe at metadata-driven
  // call sites (the Activity formatter) where a value could in principle
  // be an unrecognized or genuinely malformed historical string, not
  // just a currently-valid enum member.
  it("an unrecognized/historical status string never throws, and formats safely rather than crashing", () => {
    expect(() => formatQuoteStatusLabel("SOME_FUTURE_STATUS")).not.toThrow();
    expect(formatQuoteStatusLabel("SOME_FUTURE_STATUS")).toBe("Some Future Status");
  });

  it("an empty string never throws", () => {
    expect(() => formatQuoteStatusLabel("")).not.toThrow();
    expect(formatQuoteStatusLabel("")).toBe("");
  });

  it("a lowercase or mixed-case value still formats without throwing (never assumed to already be upper snake_case)", () => {
    expect(formatQuoteStatusLabel("draft")).toBe("Draft");
  });
});
