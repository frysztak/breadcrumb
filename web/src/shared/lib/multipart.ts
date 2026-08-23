export async function postMultipart<T>(url: string, files: File[]): Promise<T> {
  const form = new FormData();
  for (const file of files) form.append("file", file, file.name);
  const response = await fetch(url, {
    method: "POST",
    body: form,
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(`multipart request failed: HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}
