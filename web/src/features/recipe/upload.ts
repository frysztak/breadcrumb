export async function uploadRecipeImages(files: File[]): Promise<string[]> {
  const form = new FormData();
  for (const file of files) form.append("file", file, file.name);
  const response = await fetch("/api/upload?purpose=recipe-image", {
    method: "POST",
    body: form,
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(`recipe image upload failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as { blobIds: string[] };
  return body.blobIds;
}
