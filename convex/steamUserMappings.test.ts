import { expect, it } from "bun:test";
import { createInMemoryDb } from "../tests/inMemoryDb";
import { asActor } from "../tests/session";
import { updateUserAssociation as linkDriver } from "./drivers";
import { updateUserAssociation as reassign } from "./steamUserMappings";

async function setup() {
  const state = createInMemoryDb();
  const roleId = await state.insert("roles", { name: "driver", displayName: "Driver" });
  const user = (name: string) => state.insert("users", { name, roleId, createdAt: 1 });
  const actor = await user("Manager");
  const oldUserId = await user("Old");
  const newUserId = await user("New");
  const mapping = { steamId: "123", userId: oldUserId, createdAt: 1, isBanned: true, note: "Suspended" };
  const id = await state.insert("steamUserMappings", mapping);
  return { state, actor, oldUserId, newUserId, mapping, id };
}

it("reuses the Steam mapping when linking an unlinked driver and relinking it", async () => {
  const { state, actor, oldUserId, newUserId, mapping, id } = await setup();
  const driverId = await state.insert("drivers", { steamId: mapping.steamId, driverName: "Driver", createdAt: 1 });
  for (const userId of [newUserId, oldUserId]) {
    await asActor(linkDriver, actor, "event_manager")._handler(state.ctx, {
      driverId, newUserId: userId, userId: actor,
    });
    expect((await state.get(driverId))?.userId).toBe(userId);
    expect(await state.ctx.db.query("steamUserMappings").collect())
      .toMatchObject([{ ...mapping, _id: id, userId }]);
  }
});

it("requires the expected Steam owner and preserves moderation fields on reassignment", async () => {
  const { state, actor, oldUserId, newUserId, mapping, id } = await setup();
  const update = asActor(reassign, actor, "steward")._handler;
  const args = { currentUserId: actor, oldUserId, newUserId, steamId: mapping.steamId };
  await expect(update(state.ctx, { ...args, steamId: "missing" })).rejects.toThrow("not found");
  await expect(update(state.ctx, { ...args, oldUserId: newUserId })).rejects.toThrow("expected user");
  expect(await state.get(id)).toMatchObject(mapping);
  await update(state.ctx, args);
  expect(await state.ctx.db.query("steamUserMappings").collect())
    .toMatchObject([{ ...mapping, _id: id, userId: newUserId }]);
});
