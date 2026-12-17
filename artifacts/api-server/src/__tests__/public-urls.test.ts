import { afterEach, describe, expect, it } from "vitest";
import { getPublicTrackingBase } from "../lib/public-urls";

const originalTrackingUrl = process.env.PUBLIC_TRACKING_URL;

afterEach(() => {
  if (originalTrackingUrl === undefined) {
    delete process.env.PUBLIC_TRACKING_URL;
  } else {
    process.env.PUBLIC_TRACKING_URL = originalTrackingUrl;
  }
});

describe("getPublicTrackingBase", () => {
  it("defaults to the Freightics hostname", () => {
    delete process.env.PUBLIC_TRACKING_URL;
    expect(getPublicTrackingBase()).toBe("https://freightics.olyxee.com");
  });

  it("migrates the retired Logistics hostname", () => {
    process.env.PUBLIC_TRACKING_URL = "https://logistics.olyxee.com/";
    expect(getPublicTrackingBase()).toBe("https://freightics.olyxee.com");
  });

  it("keeps supported custom tracking hosts", () => {
    process.env.PUBLIC_TRACKING_URL = "https://tracking.example.com/";
    expect(getPublicTrackingBase()).toBe("https://tracking.example.com");
  });
});
