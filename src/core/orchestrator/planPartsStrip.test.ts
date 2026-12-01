import { describe, expect, it } from "vitest";
import { placePlanStrips } from "./planPartsStrip";

/**
 * Where a plan card's strips go in the author's body (INF-7986's plan, the
 * captain's pick "After the plan's questions, before its folded sections"):
 * the captain reads what the plan is before what its approval starts.
 */
describe("placePlanStrips", () => {
  const STRIP = '<section class="inf-plan-parts" data-inf-plan-parts>…</section>';

  it("puts the strips after the plan's words and questions, before its trailing folded sections", () => {
    const body =
      '<p>I recommend no new switch.</p>\n<fieldset><legend>1. Add the switch?</legend><label><input type="radio" name="switch" value="no"> No</label></fieldset>\n<details><summary>Spec for the builder</summary><p>Copy on pointer up.</p></details>\n<!-- folded -->\n<details><summary>Assumptions</summary><p>None.</p></details>\n';
    expect(placePlanStrips(body, STRIP)).toBe(
      `<p>I recommend no new switch.</p>\n<fieldset><legend>1. Add the switch?</legend><label><input type="radio" name="switch" value="no"> No</label></fieldset>\n${STRIP}<details><summary>Spec for the builder</summary><p>Copy on pointer up.</p></details>\n<!-- folded -->\n<details><summary>Assumptions</summary><p>None.</p></details>\n`,
    );
  });

  it("puts them last when the body ends in anything but a folded section", () => {
    const body =
      "<p>One part.</p><details><summary>Why</summary><p>It is small.</p></details><p>Approve to start it.</p>";
    expect(placePlanStrips(body, STRIP)).toBe(`${body}${STRIP}`);
  });

  it("counts only folded sections at the top level of the body", () => {
    const body =
      "<p>One part.</p><fieldset><legend>Where?</legend><details><summary>Options</summary><p>Two.</p></details></fieldset>";
    expect(placePlanStrips(body, STRIP)).toBe(`${body}${STRIP}`);
  });

  it("keeps the author's text as written, entities and an unclosed fold included", () => {
    const body = "<p>Tom &amp; Jerry&nbsp;start<br>here</p><details><summary>Spec</summary>";
    expect(placePlanStrips(body, STRIP)).toBe(
      `<p>Tom &amp; Jerry&nbsp;start<br>here</p>${STRIP}<details><summary>Spec</summary>`,
    );
  });
});
