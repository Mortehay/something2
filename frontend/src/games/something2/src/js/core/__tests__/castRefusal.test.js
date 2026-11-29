import { describe, it, expect } from "vitest";
import { beginCast, noteCastSent, rollbackCast, refusalText } from "../castRefusal.js";
import { t, setLang, getLang } from "../../i18n/i18n.js";

const game = () => ({ skillCooldowns: new Map(), localMana: 50, localStamina: 40, activeForm: null });

function cast(g, id, { form } = {}) {
  const pending = beginCast(g, id);
  g.localMana -= 20;
  g.skillCooldowns.set(id, 9000);
  if (form !== undefined) g.activeForm = form;
  noteCastSent(g, pending);
}

describe("a refused cast", () => {
  it("gives back the cooldown, the cost and the shape", () => {
    const g = game();
    cast(g, "x", { form: "bear" });
    expect(rollbackCast(g, "x")).toBe(true);
    expect(g.skillCooldowns.has("x")).toBe(false);
    expect(g.localMana).toBe(50);
    expect(g.localStamina).toBe(40);
    expect(g.activeForm).toBe(null);
  });

  it("restores the previous cooldown stamp", () => {
    const g = game();
    g.skillCooldowns.set("x", 100);
    cast(g, "x");
    rollbackCast(g, "x");
    expect(g.skillCooldowns.get("x")).toBe(100);
  });

  it("leaves a value the server has overwritten since", () => {
    const g = game();
    cast(g, "x");
    g.localMana = 48; // a state frame arrived
    rollbackCast(g, "x");
    expect(g.localMana).toBe(48);
    expect(g.skillCooldowns.has("x")).toBe(false);
  });

  it("does nothing twice, or for a skill never sent", () => {
    const g = game();
    cast(g, "x");
    rollbackCast(g, "x");
    expect(rollbackCast(g, "x")).toBe(false);
    expect(rollbackCast(g, "y")).toBe(false);
  });

  it("has a Ukrainian line for every refusal", () => {
    const was = getLang();
    setLang("uk");
    const messages = [
      "amber", "dead", "interrupted", "stunned", "silenced", "not_learned", "weapon_mismatch",
      "requirements_unmet", "form", "mana", "stamina", "hp", "cooldown", undefined, "something_new",
    ].map((reason) => ({ reason }));
    messages.push(
      { reason: "requirements_unmet", error: "No wounded ally nearby" },
      { reason: "requirements_unmet", error: "Not enough life to transfuse" },
      { reason: "requirements_unmet", error: "Requires Level 10, 20 Strength" },
      { reason: "weapon_mismatch", error: "Requires Bow / Crossbow (Equipped: Unarmed)" },
      { reason: "form", error: "Requires Wolf Form" },
    );
    for (const msg of messages) expect(t(refusalText(msg)), JSON.stringify(msg)).toMatch(/^[^A-Za-z]+$/);
    setLang(was);
  });
});
