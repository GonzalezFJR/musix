"""Almacenamiento canónico en S3 (o S3-compatible) vía boto3."""

from __future__ import annotations

import hashlib
from typing import Optional

from .base import PreconditionFailed, StorageBackend


class S3Storage(StorageBackend):
    def __init__(
        self,
        bucket: str,
        region: str = "eu-west-1",
        endpoint_url: Optional[str] = None,
        prefix: str = "",
        access_key_id: Optional[str] = None,
        secret_access_key: Optional[str] = None,
    ):
        import boto3

        if not bucket:
            raise RuntimeError("El almacenamiento S3 requiere S3_BUCKET_NAME")

        self.bucket = bucket
        self.prefix = prefix.strip("/")
        self._client = boto3.client(
            "s3",
            region_name=region,
            endpoint_url=endpoint_url or None,
            aws_access_key_id=access_key_id or None,
            aws_secret_access_key=secret_access_key or None,
        )

    def _full(self, key: str) -> str:
        return f"{self.prefix}/{key}" if self.prefix else key

    def put(self, key: str, data: bytes) -> None:
        self._client.put_object(Bucket=self.bucket, Key=self._full(key), Body=data)

    def get(self, key: str) -> bytes:
        from botocore.exceptions import ClientError

        try:
            resp = self._client.get_object(Bucket=self.bucket, Key=self._full(key))
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code")
            if code in ("NoSuchKey", "404"):
                raise FileNotFoundError(key) from exc
            raise
        return resp["Body"].read()

    def put_if(self, key: str, data: bytes, *, previous: bytes) -> None:
        """Escritura condicional de S3 (`If-Match`): atómica en el propio S3.

        El ETag de un objeto subido de una vez (sin KMS) es el MD5 del contenido, así
        que se puede calcular de `previous` sin otra petición. Si el bucket usara otro
        esquema de ETag, S3 respondería 412 aunque el contenido coincida: entonces se
        relee el objeto y, si es el esperado, se reintenta con su ETag real.
        """
        from botocore.exceptions import ClientError

        etag = f'"{hashlib.md5(previous).hexdigest()}"'  # noqa: S324 — es el ETag de S3, no seguridad
        for attempt in range(2):
            try:
                self._client.put_object(Bucket=self.bucket, Key=self._full(key), Body=data, IfMatch=etag)
                return
            except ClientError as exc:
                code = exc.response.get("Error", {}).get("Code")
                status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
                if code in ("NoSuchKey", "404") or status == 404:
                    raise PreconditionFailed(key) from exc
                # 412: no coincide; 409: otra escritura condicional en curso.
                if code not in ("PreconditionFailed", "ConditionalRequestConflict") and status not in (409, 412):
                    raise
                if attempt:
                    raise PreconditionFailed(key) from exc
                try:
                    current = self._client.get_object(Bucket=self.bucket, Key=self._full(key))
                except ClientError as exc2:
                    raise PreconditionFailed(key) from exc2
                if current["Body"].read() != previous:
                    raise PreconditionFailed(key) from exc
                etag = current["ETag"]

    def delete(self, key: str) -> None:
        self._client.delete_object(Bucket=self.bucket, Key=self._full(key))

    def delete_prefix(self, prefix: str) -> None:
        full = self._full(prefix)
        paginator = self._client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=self.bucket, Prefix=full):
            objs = [{"Key": o["Key"]} for o in page.get("Contents", [])]
            if objs:
                self._client.delete_objects(Bucket=self.bucket, Delete={"Objects": objs})

    def exists(self, key: str) -> bool:
        from botocore.exceptions import ClientError

        try:
            self._client.head_object(Bucket=self.bucket, Key=self._full(key))
            return True
        except ClientError:
            return False
