import { expect, test } from "nsh/test";
import { clearImageRequests, requestImage, type ImageRequest } from "./imageCache";

function image(key: string, load: () => Promise<string>, details = false): ImageRequest {
  return { key, pluginId: "test.images", details, load };
}

test("visible images share lookahead reads and Details skips ahead of recycled and speculative cells", async () => {
  const order: string[] = [];
  let release!: (url: string) => void;
  const first = image("first", () => new Promise<string>((resolve) => {
    order.push("first");
    release = resolve;
  }));
  const next = (name: string, details = false) => image(name, async () => {
    order.push(name);
    return name;
  }, details);
  requestImage(first);
  let displayed = "";
  requestImage(first, (url) => { displayed = url; });
  requestImage(next("prefetch"));
  const cancel = requestImage(next("gone"), () => {});
  cancel?.();
  requestImage(next("visible"), () => {});
  const done = new Promise<string>((resolve) => {
    requestImage(next("details", true), () => {});
    requestImage(next("last"), resolve);
  });
  expect(order).toEqual(["first"]);
  release("ready");
  await done;
  expect(displayed).toBe("ready");
  expect(order).toEqual(["first", "details", "visible", "last", "prefetch"]);
  clearImageRequests("test.images");
});

test("disabled plugins cannot repopulate automatic images after reactivation", async () => {
  let release!: (url: string) => void;
  let stale = false;
  requestImage(image("item", () => new Promise((resolve) => { release = resolve; })), () => { stale = true; });
  clearImageRequests("test.images");
  const fresh = new Promise<string>((resolve) => {
    requestImage(image("item", async () => "new"), resolve);
  });
  release("old");
  expect(await fresh).toBe("new");
  expect(stale).toBe(false);
  clearImageRequests("test.images");
});

test("archive detail images are never reused after the request finishes", async () => {
  let reads = 0;
  const member = { ...image("member", async () => String(++reads), true), transient: true };
  const inspect = () => new Promise<string>((resolve) => { requestImage(member, resolve); });
  expect(await inspect()).toBe("1");
  expect(await inspect()).toBe("2");
});
