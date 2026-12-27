import { oc } from "@orpc/contract";
import { z } from "zod";
import { viewSchema, viewUpdatesSchema } from "../schemas.js";
export const viewsClientContract = {
  addView: oc.input(z.object({ data: viewSchema.nullable(), addToHistory: z.boolean().optional() })).output(viewSchema),
  updateView: oc.input(z.object({ id: z.string(), updates: viewUpdatesSchema })).output(z.void()),
  deleteView: oc.input(z.object({ id: z.string(), addToHistory: z.boolean().optional() })).output(z.void()),
};
