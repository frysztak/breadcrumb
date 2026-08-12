import { beforeAll, describe, expect, it } from "vitest";

import { useRollback, useTestDb, type Db } from "../harness/db.js";

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];

beforeAll(async () => {
  ({ db } = await useTestDb());
  const { callAs } = await import("../harness/caller.js");
  const factories = await import("../harness/factories.js");
  ({ makeUser } = factories);
  caller = callAs(await makeUser(db, { email: "tags-user@example.com" }), db);
}, 180_000);

describe("tags.list", () => {
  it("returns existing tags in name order and filters an autocomplete query", async () => {
    await caller.recipes.create({
      title: "Tagged recipe",
      state: "draft",
      tags: ["Dinner", "Dessert", "Breakfast"],
      steps: [],
      ingredients: [],
    });

    await expect(caller.tags.list({})).resolves.toMatchObject({
      items: [{ name: "Breakfast" }, { name: "Dessert" }, { name: "Dinner" }],
    });
    await expect(caller.tags.list({ q: "des" })).resolves.toMatchObject({
      items: [{ name: "Dessert" }],
    });
  });
});
