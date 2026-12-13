from __future__ import annotations

import httpx


class PrivateSupabaseStorageClient:
    def __init__(self, supabase_url: str, service_role_key: str, timeout_seconds: float = 60.0) -> None:
        self._base_url = supabase_url.rstrip("/")
        self._headers = {
            "Authorization": f"Bearer {service_role_key}",
            "apikey": service_role_key,
        }
        self._timeout = timeout_seconds

    def download_private_object(self, bucket: str, object_path: str) -> bytes:
        clean_path = object_path.lstrip("/")
        url = f"{self._base_url}/storage/v1/object/{bucket}/{clean_path}"
        with httpx.Client(timeout=self._timeout) as client:
            resp = client.get(url, headers=self._headers)
            resp.raise_for_status()
            return resp.content

    def upload_private_png(self, bucket: str, object_path: str, png_bytes: bytes) -> str:
        clean_path = object_path.lstrip("/")
        url = f"{self._base_url}/storage/v1/object/{bucket}/{clean_path}"
        headers = {
            **self._headers,
            "Content-Type": "image/png",
            "x-upsert": "true",
        }
        with httpx.Client(timeout=self._timeout) as client:
            resp = client.post(url, headers=headers, content=png_bytes)
            resp.raise_for_status()
        return clean_path
