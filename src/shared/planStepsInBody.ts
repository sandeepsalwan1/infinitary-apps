/**
 * A plan card's body without the host's panel of the captain's steps
 * (`planStepsPanel`, src/core/orchestrator/planPartsStrip.ts): for a reader
 * that draws those steps itself above the body, and for an ended card, which
 * no longer asks for them.
 */
export function withoutPlanStepsPanel(body: string): string {
  return body.replace(/<section class="inf-plan-steps" data-inf-plan-steps>.*?<\/section>/gs, "");
}
