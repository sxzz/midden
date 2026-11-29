import { describe, expect, it } from "vitest";
import { buildAPITwitterStatus } from "./processor.js";
import type { TwitterBuildHost } from "./build-host.js";

const host: TwitterBuildHost = {
  t: (key: string) => key,
  twitterProxy: {
    fetch: async () => {
      throw new Error("Unexpected request");
    },
  },
  shouldTranscodeGif: () => false,
} as unknown as TwitterBuildHost;

const photo = (id: string, availability?: object) => ({
  id_str: id,
  media_key: `3_${id}`,
  type: "photo",
  display_url: "pic.example.test/fixture",
  expanded_url: "https://example.test/fixture/photo/1",
  url: "https://t.example.test/fixture",
  indices: [12, 35],
  media_url_https: `https://media.test/${id}.jpg`,
  original_info: { width: 800, height: 600 },
  ...(availability ? { ext_media_availability: availability } : {}),
});

const video = (id: string, availability?: object) => ({
  ...photo(id, availability),
  type: "video",
  video_info: {
    aspect_ratio: [16, 9],
    duration_millis: 1000,
    variants: [
      {
        bitrate: 832000,
        content_type: "video/mp4",
        url: `https://media.test/${id}/vid/avc1/640x360/v.mp4`,
      },
    ],
  },
});

const tweet = (media: object[]) => ({
  __typename: "Tweet",
  rest_id: "900123",
  core: {
    user_results: {
      result: {
        __typename: "User",
        rest_id: "42",
        legacy: { screen_name: "fixture", name: "Fixture" },
      },
    },
  },
  legacy: {
    id_str: "900123",
    full_text: "fixture text https://t.example.test/fixture",
    created_at: "Mon Jan 01 00:00:00 +0000 2024",
    entities: { urls: [], hashtags: [], user_mentions: [], media },
    extended_entities: { media },
  },
});

const build = async (media: object[]) =>
  (await buildAPITwitterStatus(
    host,
    tweet(media) as never,
    undefined,
    null,
    false,
    false,
  )) as { media: { all?: { id: string }[]; photos?: unknown[]; videos?: unknown[] } };

describe("media availability", () => {
  it("leaves out media X marks unavailable, whatever the reason", async () => {
    const status = await build([
      photo("101", { status: "Available" }),
      photo("102", { status: "Unavailable", reason: "Deleted" }),
      photo("103"),
      video("104", { status: "Unavailable", reason: "Copyright" }),
      video("105"),
    ]);
    expect(status.media.all?.map((m) => m.id)).toEqual(["101", "103", "105"]);
    expect(status.media.photos).toHaveLength(2);
    expect(status.media.videos).toHaveLength(1);
  });

  it("lists no media when all are unavailable", async () => {
    const status = await build([
      photo("102", { status: "Unavailable", reason: "Deleted" }),
    ]);
    expect(status.media.all).toBeUndefined();
    expect(status.media.photos).toBeUndefined();
  });
});
