import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CopyObjectCommand,
    CreateBucketCommand,
    CreateMultipartUploadCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    ListPartsCommand,
    PutObjectCommand,
    S3Client,
    UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Env } from "../env.js";

export interface OpenedObject {
    body: ReadableStream;
    contentLength: number;
    contentRange?: string;
    status: 200 | 206;
}

export interface ObjectStorage {
    ensureBucket(): Promise<void>;
    createMultipart(key: string, contentType: string): Promise<{ uploadId: string }>;
    presignPart(key: string, uploadId: string, partNumber: number): Promise<string>;
    listRemoteParts(key: string, uploadId: string): Promise<{ partNumber: number; etag: string; size: number }[]>;
    completeMultipart(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void>;
    abortMultipart(key: string, uploadId: string): Promise<void>;
    head(key: string): Promise<{ size: number } | null>;
    sha256(key: string): Promise<string>;
    delete(key: string): Promise<void>;
    copy(from: string, to: string): Promise<void>;
    put(key: string, body: Uint8Array, contentType: string): Promise<void>;
    presignGet(key: string, expiresSec: number): Promise<string>;
    open(key: string, range?: string): Promise<OpenedObject>;
    /** Absolute filesystem path when the object is local; otherwise null. */
    localPath?(key: string): Promise<string | null>;
}

export function createS3Storage(env: Env): ObjectStorage {
    const client = new S3Client({
        region: env.s3Region,
        endpoint: env.s3Endpoint,
        forcePathStyle: true,
        credentials: { accessKeyId: env.s3AccessKey, secretAccessKey: env.s3SecretKey },
    });
    const Bucket = env.s3Bucket;
    return {
        async ensureBucket() {
            try {
                await client.send(new HeadBucketCommand({ Bucket }));
            } catch {
                await client.send(new CreateBucketCommand({ Bucket }));
            }
        },
        async createMultipart(key, contentType) {
            const out = await client.send(
                new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: contentType }),
            );
            if (!out.UploadId) throw new Error("multipart upload was not created");
            return { uploadId: out.UploadId };
        },
        async presignPart(key, uploadId, partNumber) {
            return getSignedUrl(
                client,
                new UploadPartCommand({ Bucket, Key: key, UploadId: uploadId, PartNumber: partNumber }),
                { expiresIn: 60 * 20 },
            );
        },
        async listRemoteParts(key, uploadId) {
            const out = await client.send(new ListPartsCommand({ Bucket, Key: key, UploadId: uploadId }));
            return (out.Parts ?? []).map((part) => ({
                partNumber: part.PartNumber ?? 0,
                etag: part.ETag ?? "",
                size: part.Size ?? 0,
            }));
        },
        async completeMultipart(key, uploadId, parts) {
            await client.send(
                new CompleteMultipartUploadCommand({
                    Bucket,
                    Key: key,
                    UploadId: uploadId,
                    MultipartUpload: {
                        Parts: parts
                            .slice()
                            .sort((a, b) => a.partNumber - b.partNumber)
                            .map((part) => ({ ETag: part.etag, PartNumber: part.partNumber })),
                    },
                }),
            );
        },
        async abortMultipart(key, uploadId) {
            await client.send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId }));
        },
        async head(key) {
            try {
                const out = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
                return { size: Number(out.ContentLength ?? 0) };
            } catch {
                return null;
            }
        },
        async sha256(key) {
            const out = await client.send(new GetObjectCommand({ Bucket, Key: key }));
            if (!out.Body) throw new Error("empty object");
            const hash = createHash("sha256");
            for await (const chunk of out.Body as AsyncIterable<Uint8Array>) hash.update(chunk);
            return hash.digest("hex");
        },
        async delete(key) {
            await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
        },
        async copy(from, to) {
            const source = `${Bucket}/${from.split("/").map(encodeURIComponent).join("/")}`;
            await client.send(new CopyObjectCommand({ Bucket, Key: to, CopySource: source }));
        },
        async put(key, body, contentType) {
            await client.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }));
        },
        async presignGet(key, expiresSec) {
            return getSignedUrl(client, new GetObjectCommand({ Bucket, Key: key }), { expiresIn: expiresSec });
        },
        async open(key, range) {
            const out = await client.send(new GetObjectCommand({ Bucket, Key: key, Range: range }));
            if (!out.Body) throw new Error("empty object");
            const node = out.Body as Readable;
            return {
                body: Readable.toWeb(node) as ReadableStream,
                contentLength: Number(out.ContentLength ?? 0),
                contentRange: out.ContentRange,
                status: range ? 206 : 200,
            };
        },
    };
}
