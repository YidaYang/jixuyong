import { createHash } from "node:crypto";
import { AppError } from "./auth.mjs";

// 内容相同只是字段顺序不同的重试，摘要必须一致：对象的键排序后再序列化。
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export function idempotency(db, now) {
  return async (user, request, action, prepare) => {
    const key = request?.key;
    if (key && !/^[A-Za-z0-9_-]{8,80}$/.test(key))
      throw new AppError("请求标识格式无效");
    if (prepare) await prepare();
    if (!key) return action();

    const digest = createHash("sha256")
      .update(canonical(request.input))
      .digest("hex");
    const identity = [user.id, key, request.route];
    return db.tx(async () => {
      // Claim the unique request row. An empty response only exists in this transaction.
      await db.run(
        "INSERT INTO idempotency(user_id,request_key,route,digest,response,created_at) VALUES(?,?,?,?,'',?) ON DUPLICATE KEY UPDATE digest=idempotency.digest",
        [...identity, digest, now()],
      );
      const prior = await db.get(
        "SELECT digest,response FROM idempotency WHERE user_id=? AND request_key=? AND route=? FOR UPDATE",
        identity,
      );
      if (prior.digest !== digest)
        throw new AppError("同一请求标识不能用于不同内容", 409);
      if (prior.response !== "") return JSON.parse(prior.response);

      const result = await action();
      await db.run(
        "UPDATE idempotency SET response=? WHERE user_id=? AND request_key=? AND route=?",
        [JSON.stringify(result), ...identity],
      );
      return result;
    });
  };
}
