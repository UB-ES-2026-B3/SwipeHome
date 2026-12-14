"""US12 por las rutas HTTP con Firebase local y blobs aislados por prueba."""
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from threading import Barrier, Lock
from types import SimpleNamespace
from unittest.mock import patch

from azure.core.exceptions import ResourceNotFoundError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client
from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart
from google.api_core.exceptions import ServiceUnavailable
from PIL import Image

from accounts import repository
from qa.fixtures import EmulatorFixture, scoped_collections

ME = "/api/profile/me"
PHOTO = ME + "/photo"


class MemoryBlobs:
    def __init__(self):
        self.items = {}
        self.lock = Lock()
        self.uploaded = None
        self.fail_delete = False

    def get_blob_client(self, key):
        store = self

        class Blob:
            def upload_blob(self, data, *, overwrite, content_settings):
                with store.lock:
                    assert not overwrite and key not in store.items
                    store.items[key] = data
                if store.uploaded:
                    store.uploaded()

            def download_blob(self):
                with store.lock:
                    if key not in store.items:
                        raise ResourceNotFoundError()
                    data = store.items[key]
                return SimpleNamespace(readall=lambda: data)

            def delete_blob(self):
                with store.lock:
                    if store.fail_delete:
                        raise OSError()
                    if key not in store.items:
                        raise ResourceNotFoundError()
                    del store.items[key]

        return Blob()


def image_bytes(fmt, color="red"):
    stream = BytesIO()
    Image.new("RGB", (4, 4), color).save(stream, format=fmt)
    return stream.getvalue()


class PresentationTests(EmulatorFixture):
    def setUp(self):
        super().setUp()
        self.collections.update(scoped_collections(self, self.db, ("conversations", "photo_cleanup")))
        self.storage = MemoryBlobs()
        self.enterContext(patch.object(repository, "get_profile_container_client", return_value=self.storage))
        for uid in self.uids.values():
            repository._users().document(uid).update({
                "bio": repository.firestore.DELETE_FIELD,
                "profile_photo": repository.firestore.DELETE_FIELD,
            })

    def api(self, method, path, user=None, *, token=None, **kwargs):
        if user is not None:
            token = self.tokens[user]
        if token is not None:
            kwargs["HTTP_AUTHORIZATION"] = "Bearer " + token
        return getattr(Client(), method)(path, **kwargs)

    def json_patch(self, user, data):
        return self.api("patch", ME, user, data=data, content_type="application/json")

    def upload(self, user, data=None, mime="image/png", field="photo", count=1):
        content = data if data is not None else image_bytes("PNG")
        files = [SimpleUploadedFile("test.img", content, content_type=mime) for _ in range(count)]
        return self.api("put", PHOTO, user, data=encode_multipart(BOUNDARY, {field: files}),
                        content_type=MULTIPART_CONTENT)

    def profile_path(self, user):
        return f"/api/users/{self.uids[user]}/profile"

    def check(self, response, status):
        self.assertEqual(response.status_code, status, response.content[:250])
        self.assertIn("no-store", response.headers["Cache-Control"])
        return response

    def check_access(self, actor, target, status):
        path = self.profile_path(target)
        result = self.check(self.api("get", path, actor), status)
        image = self.check(self.api("get", path + "/photo", actor), status)
        if status == 200:
            self.assertEqual(set(result.json()), {"id", "name", "role", "bio", "photo_url"})
            self.assertEqual(result.json()["id"], self.uids[target])
            self.assertEqual(result.json()["photo_url"], path + "/photo")
            self.assertEqual(image.headers["Content-Type"], "image/png")
            self.assertEqual(image.content, image_bytes("PNG"))

    def test_explorer_seller_identity(self):
        self.seed("second", "other_seller")
        self.seed("again", "seller")
        self.check(self.upload("seller"), 200)
        ref = repository._users().document(self.uids["seller"])
        ref.update({"name": "Nombre antiguo"})
        self.addCleanup(ref.update, {"name": "Cuenta seller"})
        own = self.assert_status(self.request("GET", ME, "buyer"), 200)
        with patch.object(repository.auth, "get_users", wraps=repository.auth.get_users) as lookup:
            page = self.assert_status(self.request("GET", "/api/inmuebles/explorar", "buyer"), 200)
        lookup.assert_called_once()
        self.assertEqual(len(lookup.call_args.args[0]), 2)
        self.assertEqual(own["uid"], self.uids["buyer"])
        self.assertNotIn("id", own)
        self.assertEqual(len(page["items"]), 3)
        for item in page["items"]:
            seller = "other_seller" if item["id"] == "second" else "seller"
            self.assertEqual(item["seller_id"], self.uids[seller])
            self.assertEqual(item["seller_name"], f"Cuenta {seller}")
            self.assertEqual(item["seller_has_photo"], seller == "seller")
            self.assertNotIn("email", item)
            self.assertNotIn(self.emails[seller], str(item))
            self.assertEqual({key for key in item if key.startswith("seller")},
                             {"seller_id", "seller_name", "seller_has_photo"})
        self.check_access("buyer", "seller", 200)
        other = self.check(self.api("get", self.profile_path("other_seller"), "buyer"), 200)
        self.assertIsNone(other.json()["photo_url"])

    def test_own_profile_legacy_validation_and_new_session(self):
        for user in ("buyer", "seller"):
            with self.subTest(user=user):
                legacy = self.check(self.api("get", "/api/auth/me", user), 200).json()
                self.assertEqual(self.check(self.api("get", ME, user), 200).json(),
                                 {**legacy, "bio": "", "photo_url": None})
                text = "<b>Hola</b>" + "á" * (1000 - len("<b>Hola</b>"))
                self.assertEqual(self.check(self.json_patch(user, {"bio": text}), 200).json()["bio"], text)
                profile = self.check(self.json_patch(user, {"name": "  Nombre nuevo  "}), 200).json()
                self.assertEqual(profile["name"], "Nombre nuevo")
                self.assertEqual(profile["bio"], text)
                for invalid in (
                    {"bio": text + "x"}, {"bio": None}, {"bio": 123}, {"bio": []},
                    {"uid": "otro", "bio": ""}, {"id": "otro"}, {"role": "SELLER"},
                    {"photo_url": None}, {"profile_photo": None}, {"name": "x", "bio": ""},
                ):
                    self.check(self.json_patch(user, invalid), 400)
                self.assertEqual(self.check(self.api("get", ME, user), 200).json(), profile)
                self.assertEqual(self.check(self.api("get", ME, token=self.login(user)), 200).json(), profile)
                self.assertEqual(self.check(self.json_patch(user, {"bio": "  \t\n"}), 200).json()["bio"], "")
                self.check(self.json_patch(user, {"bio": "texto"}), 200)
                self.assertEqual(self.check(self.json_patch(user, {"bio": ""}), 200).json()["bio"], "")
                self.assertNotIn("bio", self.check(self.api("get", "/api/auth/me", user), 200).json())

    def test_us6_email_validation_and_conflict_with_bio(self):
        uid = self.uids["other"]
        email = f"updated-{uid.lower()}@example.com"
        self.check(self.json_patch("other", {"email": "invalid", "bio": "discard"}), 400)
        with patch("accounts.profile_views.get_app"), patch(
            "accounts.profile_views.auth.create_custom_token", return_value=b"continuity",
        ):
            conflict = self.json_patch("other", {"email": self.emails["seller"], "bio": "discard"})
            self.check(conflict, 409)
            self.assertEqual(self.check(self.api("get", ME, "other"), 200).json()["bio"], "")
            profile = self.check(self.json_patch("other", {"email": f" {email.upper()} ", "bio": "saved"}), 200).json()
        self.assertEqual(profile["custom_token"], "continuity")
        self.emails["other"] = email
        renewed = self.login("other")
        self.assertEqual(self.check(self.api("get", ME, token=renewed), 200).json()["email"], email)
        self.assertEqual(self.check(self.api("get", ME, token=renewed), 200).json()["bio"], "saved")
        self.tokens["other"] = renewed

    def test_photo_formats_validation_replacement_and_repeated_delete(self):
        path = self.profile_path("buyer") + "/photo"
        self.check(self.api("get", path, "buyer"), 404)
        for fmt, mime in (("JPEG", "image/jpeg"), ("PNG", "image/png"), ("WEBP", "image/webp")):
            data = image_bytes(fmt)
            self.assertEqual(self.check(self.upload("buyer", data, mime), 200).json(), {"photo_url": path})
            self.assertEqual(list(self.storage.items.values()), [data])
            image = self.check(self.api("get", path, "buyer"), 200)
            self.assertEqual(image.content, data)
            self.assertEqual(image.headers["Content-Type"], mime)
            self.assertEqual(self.check(self.api("get", ME, token=self.login("buyer")), 200).json()["photo_url"], path)
        limit_data = image_bytes("PNG") + b"\0" * (5 * 1024 * 1024 - len(image_bytes("PNG")))
        self.assertEqual(len(limit_data), 5 * 1024 * 1024)
        self.check(self.upload("buyer", limit_data, "image/png"), 200)
        self.assertEqual(self.check(self.api("get", path, "buyer"), 200).content, limit_data)
        for invalid in (
            lambda: self.upload("buyer", b"no image"),
            lambda: self.upload("buyer", image_bytes("JPEG"), "image/png"),
            lambda: self.upload("buyer", image_bytes("JPEG")[:-10], "image/jpeg"),
            lambda: self.upload("buyer", b"x" * (5 * 1024 * 1024 + 1)),
            lambda: self.upload("buyer", count=0),
            lambda: self.upload("buyer", count=2),
            lambda: self.upload("buyer", field="other"),
        ):
            self.assertEqual(self.check(invalid(), 400).json(), {
                "error": {
                    "code": "INVALID_PROFILE_PHOTO",
                    "message": "La fotografía debe ser JPEG, PNG o WebP y no superar 5 MiB.",
                },
            })
            self.assertEqual(list(self.storage.items.values()), [limit_data])
            self.assertEqual(self.check(self.api("get", path, "buyer"), 200).content, limit_data)
        for _ in range(2):
            self.assertEqual(self.check(self.api("delete", PHOTO, "buyer"), 204).content, b"")
        self.check(self.api("get", path, "buyer"), 404)
        self.assertIsNone(self.check(self.api("get", ME, "buyer"), 200).json()["photo_url"])
        self.assertFalse(self.storage.items)

    def test_authentication_scope_and_live_revocation(self):
        for user in ("buyer", "seller", "other_seller"):
            self.check(self.upload(user), 200)
            self.check_access(user, user, 200)
        for method, path in (("get", ME), ("patch", ME), ("put", PHOTO), ("delete", PHOTO),
                             ("get", self.profile_path("buyer")), ("get", self.profile_path("buyer") + "/photo")):
            self.check(self.api(method, path), 401)
            self.check(self.api(method, path, token="invalid"), 401)
        for path in ("/api/users/missing/profile", "/api/users/missing/profile/photo"):
            self.check(self.api("get", path, "buyer"), 404)
        self.check_access("buyer", "seller", 200)
        self.check_access("seller", "buyer", 404)
        self.seed("draft", "other_seller", published=False, availability="ACTIVE")
        self.check_access("buyer", "other_seller", 404)
        self.check_access("other", "buyer", 404)

        match = self.candidate("buyer", "PENDING")
        listing = self.collections["listings"].document("home")
        listing.update({"availability": "PAUSED"})
        self.check_access("buyer", "seller", 200)
        self.check_access("seller", "buyer", 200)
        self.check_access("other_seller", "buyer", 404)
        self.check_access("buyer", "other_seller", 404)
        row = self.collections["matches"].document(match)
        row.update({"seller_uid": self.uids["other_seller"]})
        self.check_access("other_seller", "buyer", 404)
        self.check_access("buyer", "other_seller", 404)
        row.update({"seller_uid": self.uids["seller"], "status": "CONFIRMED"})
        self.check_access("buyer", "seller", 200)
        self.check_access("seller", "buyer", 200)
        chat = "/api/conversaciones/" + match
        self.check(self.api("post", f"/api/matches/{match}/conversacion", "buyer",
                                 data={}, content_type="application/json"), 201)
        self.check(self.api("get", chat, "seller"), 200)
        self.check_access("seller", "buyer", 200)
        buyer_profile = repository._users().document(self.uids["buyer"])
        buyer_profile.update({"role": "SELLER"})
        try:
            self.check(self.api("get", chat, "seller"), 200)
            self.check_access("seller", "buyer", 200)
        finally:
            buyer_profile.update({"role": "BUYER"})
        row.update({"status": "REJECTED"})
        self.check(self.api("get", chat, "seller"), 404)
        self.check_access("buyer", "seller", 404)
        self.check_access("seller", "buyer", 404)

    def test_upload_and_persistence_failures_and_ambiguous_commit(self):
        self.check(self.upload("buyer"), 200)
        previous = dict(self.storage.items)
        profile_ref = repository._users().document(self.uids["buyer"])
        previous_photo = profile_ref.get().get("profile_photo")

        def fail_upload():
            raise OSError()

        self.storage.uploaded = fail_upload
        self.check(self.upload("buyer"), 500)
        self.assertEqual(self.storage.items, previous)
        self.assertEqual(profile_ref.get().get("profile_photo"), previous_photo)
        self.storage.uploaded = None
        original = repository._run_selection_transaction

        def fail_swap(client, operation):
            if operation.__name__ == "swap":
                raise ServiceUnavailable("simulated failure")
            return original(client, operation)

        with patch.object(repository, "_run_selection_transaction", side_effect=fail_swap):
            self.check(self.upload("buyer"), 500)
        self.assertEqual(self.storage.items, previous)
        self.assertEqual(profile_ref.get().get("profile_photo"), previous_photo)

        def lose_confirmation(client, operation):
            result = original(client, operation)
            if operation.__name__ == "swap":
                raise ServiceUnavailable("simulated missing confirmation")
            return result

        with patch.object(repository, "_run_selection_transaction", side_effect=lose_confirmation):
            self.check(self.upload("buyer", image_bytes("PNG", "blue")), 500)
        self.assertEqual(repository.process_photo_cleanup(), 1)
        self.assertEqual(list(self.storage.items.values()), [image_bytes("PNG", "blue")])
        self.assertNotEqual(profile_ref.get().get("profile_photo"), previous_photo)
        photo_path = self.profile_path("buyer") + "/photo"
        self.assertEqual(self.check(self.api("get", photo_path, "buyer"), 200).content,
                         image_bytes("PNG", "blue"))

    def test_concurrent_replacements_and_deferred_cleanup(self):
        self.check(self.upload("buyer"), 200)
        barrier = Barrier(2, timeout=15)
        self.storage.uploaded = barrier.wait
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = [pool.submit(self.upload, "buyer", image_bytes("PNG", color))
                         for color in ("blue", "green")]
            for response in responses:
                self.check(response.result(timeout=45), 200)
        self.storage.uploaded = None
        self.assertEqual(len(self.storage.items), 1)
        self.storage.fail_delete = True
        self.check(self.upload("buyer"), 200)
        self.assertEqual(len(self.storage.items), 2)
        self.storage.fail_delete = False
        self.assertEqual(repository.process_photo_cleanup(), 1)
        served = self.check(self.api("get", self.profile_path("buyer") + "/photo", "buyer"), 200)
        self.assertEqual(list(self.storage.items.values()), [served.content])
