import { GenericContainer, type StartedTestContainer } from "testcontainers";

/**
 * RustFS test container (raz.11, replacing MinIO which is no longer FOSS):
 * an Apache-2.0 S3-compatible object store, pinned to the 1.0.0-rc.1 image
 * (same tag the docker compose override uses). Broad S3 core coverage —
 * bucket + object put/get/head/delete and range reads are in its
 * compatibility matrix.
 *
 * The image runs as non-root (uid 10001); testcontainers' anonymous volume
 * is writable, and RUSTFS_UNSAFE_BYPASS_DISK_CHECK skips the strict disk
 * topology checks that overlay filesystems trip.
 */
export interface RustFsHandle {
  container: StartedTestContainer;
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export const RUSTFS_IMAGE = "rustfs/rustfs:1.0.0-rc.1";
export const RUSTFS_ACCESS_KEY = "breadcrumb";
export const RUSTFS_SECRET_KEY = "breadcrumb-secret";

export async function startRustFs(): Promise<RustFsHandle> {
  const container = await new GenericContainer(RUSTFS_IMAGE)
    .withExposedPorts(9000)
    .withEnvironment({
      RUSTFS_VOLUMES: "/data",
      RUSTFS_ADDRESS: "0.0.0.0:9000",
      RUSTFS_ACCESS_KEY,
      RUSTFS_SECRET_KEY,
      RUSTFS_UNSAFE_BYPASS_DISK_CHECK: "true",
    })
    .start();

  return {
    container,
    endpoint: `http://localhost:${container.getMappedPort(9000)}`,
    bucket: "breadcrumb",
    accessKeyId: RUSTFS_ACCESS_KEY,
    secretAccessKey: RUSTFS_SECRET_KEY,
  };
}
