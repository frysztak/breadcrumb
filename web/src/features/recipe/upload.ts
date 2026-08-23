import { postMultipart } from "@/shared/lib/multipart";

export async function uploadRecipeImages(files: File[]): Promise<string[]> {
  try {
    const body = await postMultipart<{ blobIds: string[] }>(
      "/api/upload?purpose=recipe-image",
      files,
    );
    return body.blobIds;
  } catch (error) {
    throw new Error(
      `recipe image upload failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
