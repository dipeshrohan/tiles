// A node of the ontology a link names (Ontology, Plant) that the graph shown lacks: it may have been
// committed since that was read, so only a reading asked for after the link was followed can say it is
// gone ('read'), and one that failed says nothing ('failed') (U1.06, #612).

import type { Context } from './types.ts';

export interface LinkedNode {
  id: string;
  asked: 'not' | 'waiting' | 'read' | 'failed';
}

// Reads the ontology again for it; `wanted` gives the one the page still looks for.
export async function lookAgain(ctx: Context, linked: LinkedNode, wanted: () => LinkedNode | null): Promise<void> {
  const site = ctx.ontology.site?.id;
  linked.asked = 'waiting';
  const read = await ctx.ontology.reload();
  // Another site opened meanwhile: looked for there instead.
  linked.asked = ctx.ontology.site?.id !== site ? 'not' : read ? 'read' : 'failed';
  if (wanted() === linked) ctx.rerender();
}
