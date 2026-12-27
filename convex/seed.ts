import { internalMutation } from "./_generated/server";
import { formatDriverName } from "./lib/formatting";

export const seedRoles = internalMutation({
  args: {},
  handler: async (ctx) => {
    const roles = [
      { name: "driver", displayName: "Driver" },
      { name: "steward", displayName: "Steward" },
      { name: "head_steward", displayName: "Head Steward" },
      { name: "event_manager", displayName: "Event Manager" },
      { name: "league_manager", displayName: "League Manager" },
    ];

    for (const role of roles) {
      const existing = await ctx.db
        .query("roles")
        .withIndex("by_name", (q) => q.eq("name", role.name))
        .first();

      if (!existing) {
        await ctx.db.insert("roles", role);
      }
    }

    return "Roles seeded successfully";
  },
});

export const seedDemoUsers = internalMutation({
  args: {},
  handler: async (ctx) => {
    const roleId = async (name: string) => {
      const role = await ctx.db
        .query("roles")
        .withIndex("by_name", (q) => q.eq("name", name))
        .first();
      if (!role) throw new Error(`${name} role not found. Run seedRoles first.`);
      return role._id;
    };

    const demoUsers = [
      {
        name: "Demo Head Steward",
        discordId: "demo-head-steward-001",
        roleId: await roleId("head_steward"),
      },
      {
        name: "Demo Steward",
        discordId: "demo-steward-001",
        roleId: await roleId("steward"),
      },
      {
        name: "Demo Event Manager",
        discordId: "demo-event-manager-001",
        roleId: await roleId("event_manager"),
      },
      {
        name: "Demo League Manager",
        discordId: "demo-league-manager-001",
        roleId: await roleId("league_manager"),
      },
    ];

    for (const demoUser of demoUsers) {
      const existing = await ctx.db
        .query("users")
        .withIndex("by_discord_id", (q) => q.eq("discordId", demoUser.discordId))
        .first();

      if (!existing) {
        await ctx.db.insert("users", {
          ...demoUser,
          createdAt: Date.now(),
        });
      }
    }

    return "Demo users seeded successfully";
  },
});

export const migrateDriverOfficialNames = internalMutation({
  args: {},
  handler: async (ctx) => {
    // Get all drivers that don't have an officialName
    const drivers = await ctx.db.query("drivers").collect();
    const driversWithoutOfficialName = drivers.filter((d) => !d.officialName);

    if (driversWithoutOfficialName.length === 0) {
      return "No drivers need migration - all drivers already have officialName";
    }

    let migratedCount = 0;
    let errorCount = 0;

    for (const driver of driversWithoutOfficialName) {
      try {
        // Generate officialName using the formatting function
        const officialName = formatDriverName(driver.driverName);
        
        await ctx.db.patch(driver._id, {
          officialName,
        });
        
        migratedCount++;
      } catch (error) {
        console.error(`Failed to migrate driver ${driver._id}:`, error);
        errorCount++;
      }
    }

    return `Migration complete: ${migratedCount} drivers updated, ${errorCount} errors`;
  },
});
