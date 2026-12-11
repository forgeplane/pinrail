// The pictures of attached images, which hold memory until they are
// revoked.
import { act, useEffect, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render } from "../../testing/render";
import { MessageFileChips, useMessageFiles, type FileStore } from "./messageFiles";

const probe: {
  attach?: (files: File[]) => void;
  setStore?: (store: FileStore) => void;
  removeAll?: () => void;
} = {};

function Box({ first }: { first: FileStore }) {
  const [store, setStore] = useState(first);
  const { files, attach, remove } = useMessageFiles(store, () => {});
  useEffect(() => {
    probe.attach = attach;
    probe.setStore = setStore;
    probe.removeAll = () => files.forEach(remove);
  }, [attach, files, remove]);
  return <MessageFileChips files={files} onRemove={() => {}} />;
}

const image = () => new File(["png"], "shot.png", { type: "image/png" });
const pending = (key: string): FileStore => ({ key, save: () => new Promise(() => {}) });

/** Attaches an image and answers its preview's address. */
async function attachImage() {
  const create = vi.spyOn(URL, "createObjectURL");
  await act(async () => probe.attach!([image()]));
  const url = create.mock.results[0].value as string;
  create.mockRestore();
  return url;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

test("the preview of a file that fails to upload is revoked", async () => {
  let fail!: (error: Error) => void;
  const store: FileStore = { key: "test:failing", save: () => new Promise((_, reject) => (fail = reject)) };
  await render(<Box first={store} />, { bare: true });
  const url = await attachImage();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  await act(async () => fail(new Error("disk full")));
  expect(revoke).toHaveBeenCalledWith(url);
});

test("the previews of the last session's files are revoked when the session changes", async () => {
  await render(<Box first={pending("test:a")} />, { bare: true });
  const url = await attachImage();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  await act(async () => probe.setStore!(pending("test:b")));
  expect(revoke).toHaveBeenCalledWith(url);
});

test("the previews are revoked when the message box goes away", async () => {
  const { unmount } = await render(<Box first={pending("test:a")} />, { bare: true });
  const url = await attachImage();
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  unmount();
  expect(revoke).toHaveBeenCalledWith(url);
});

/** A store whose save answers when the test says. */
function held(key: string) {
  let finish!: (saved: { path: string; name: string }) => void;
  const store: FileStore = { key, save: () => new Promise((resolve) => (finish = resolve)) };
  return { store, finish: (path: string) => finish({ path, name: "shot.png" }) };
}
const chips = () =>
  [...document.querySelectorAll(".msg-file, [data-saving], [title]")].map((e) => e.getAttribute("title"));

test("a file that finishes uploading after the session is left is there on return", async () => {
  const a = held("test:a");
  await render(<Box first={a.store} />, { bare: true });
  await act(async () => probe.attach!([image()]));
  await act(async () => probe.setStore!(pending("test:b")));
  await act(async () => a.finish("/files/shot.png"));
  await act(async () => probe.setStore!(a.store));
  expect(chips()).toContain("/files/shot.png");
});

test("a file that finishes uploading after the message box is gone is there when it opens again", async () => {
  const a = held("test:a");
  const { unmount } = await render(<Box first={a.store} />, { bare: true });
  await act(async () => probe.attach!([image()]));
  unmount();
  await act(async () => a.finish("/files/shot.png"));
  await render(<Box first={a.store} />, { bare: true });
  expect(chips()).toContain("/files/shot.png");
});

test("a file that finishes uploading after the person returned is shown", async () => {
  const a = held("test:a");
  await render(<Box first={a.store} />, { bare: true });
  await act(async () => probe.attach!([image()]));
  await act(async () => probe.setStore!(pending("test:b")));
  await act(async () => probe.setStore!(a.store));
  await act(async () => a.finish("/files/shot.png"));
  expect(chips()).toContain("/files/shot.png");
});

test("a file removed while it uploads stays removed", async () => {
  const a = held("test:a");
  await render(<Box first={a.store} />, { bare: true });
  await act(async () => probe.attach!([image()]));
  await act(async () => probe.removeAll!());
  await act(async () => a.finish("/files/shot.png"));
  expect(chips()).not.toContain("/files/shot.png");
});
