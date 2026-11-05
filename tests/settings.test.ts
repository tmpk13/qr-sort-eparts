// Settings kept in localStorage: stored values over the defaults, older names carried over.
import { describe, expect, test } from "bun:test";
import { DEFAULTS, migrate } from "../src/settings.ts";

describe("stored settings", () => {
    test("the bag being filled, stored by older versions as currentBagId, becomes the place being filled", () => {
        expect(migrate({ currentBagId: "bag-3" }).currentPlaceId).toBe("bag-3");
        expect(migrate({ currentBagId: "bag-3", currentPlaceId: "box-2" }).currentPlaceId).toBe("box-2");
        expect("currentBagId" in migrate({ currentBagId: "bag-3" })).toBe(false);
        expect(migrate({ autoSave: false })).toEqual({ ...DEFAULTS, autoSave: false });
    });
});
