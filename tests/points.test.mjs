import assert from "node:assert/strict";
import test from "node:test";
import { createPointsAccount } from "../server/points.mjs";

test("按件和按重量计分均保留三位小数，乘积向下取整", async () => {
  let rule = { version: 2, basis: "weight", rate: 200 };
  const account = createPointsAccount({ get: async () => rule });
  const donation = { category: "书籍教材", weight: 1.005, actual_quantity: 2 };

  assert.deepEqual(await account.donationReward(donation), {
    rule,
    points: 201,
  });

  rule = { ...rule, rate: 199.999 };
  assert.equal((await account.donationReward(donation)).points, 200);

  rule = { ...rule, basis: "quantity", rate: 1.999 };
  assert.equal((await account.donationReward(donation)).points, 3);
});
