import assert from "node:assert/strict";
import { test } from "node:test";
import { clientContract, opSchema } from "../dist/esm/index.js";

test("flat mutating client procedures match operation variants", () => {
  const procedures = Object.keys(clientContract).filter((name) =>
    !["getTable", "getDiagram", "exportSQL", "exportDBML", "importDBML"].includes(name),
  );
  const variants = opSchema._zod.def.options.map((option) => option.shape.type.value);
  assert.deepEqual(procedures.sort(), variants.sort());
});
