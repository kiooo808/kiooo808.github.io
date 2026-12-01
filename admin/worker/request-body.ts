import { HttpError } from "./types";

export async function limitedBody(request: Request, limit: number) {
  if (Number(request.headers.get("Content-Length")) > limit)
    throw new HttpError(413, "内容或附件过大。");
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  let size = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new HttpError(413, "内容或附件超过大小限制。");
    }
    chunks.push(value);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export async function jsonBody(request: Request, limit = 2_000_000) {
  const data = await limitedBody(request, limit);
  try {
    return JSON.parse(new TextDecoder().decode(data));
  } catch {
    throw new HttpError(400, "请求格式不正确。");
  }
}
