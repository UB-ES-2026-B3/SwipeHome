"""US10: tests unitarios y de integración para consulta, edición y disponibilidad."""
import io
import json
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest import skipUnless
from unittest.mock import MagicMock, patch
from uuid import uuid4

from PIL import Image
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, SimpleTestCase
from firebase_admin import auth
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore

from accounts import repository as repo
from properties.test_discovery import listing


def make_test_image(format="JPEG", size=(100, 100), color="blue"):
    buf = io.BytesIO()
    img = Image.new("RGB", size, color=color)
    img.save(buf, format=format)
    buf.seek(0)
    ext = "jpg" if format == "JPEG" else format.lower()
    content_type = "image/jpeg" if format == "JPEG" else f"image/{format.lower()}"
    return SimpleUploadedFile(f"photo.{ext}", buf.getvalue(), content_type=content_type)


class ManagementHttpTests(SimpleTestCase):
    def setUp(self):
        self.enterContext(patch("accounts.authentication.get_app"))
        self.verify = self.enterContext(
            patch("accounts.authentication.auth.verify_id_token",
                  return_value={"uid": "seller", "auth_time": 123})
        )
        self.enterContext(patch.object(repo, "is_session_revoked", return_value=False))
        self.profile = self.enterContext(
            patch.object(repo, "get_user_profile",
                         return_value={"role": "SELLER", "name": "Seller Name", "uid": "seller"})
        )
        self.client = Client(enforce_csrf_checks=True)

    def request(self, method, path, token="token", data=None, content_type="application/json"):
        headers = {"HTTP_AUTHORIZATION": f"Bearer {token}"} if token else {}
        if method == "get":
            return self.client.get(path, **headers)
        if content_type == "application/json":
            body = json.dumps(data) if data is not None else None
            return getattr(self.client, method)(path, body, content_type=content_type, **headers)
        return getattr(self.client, method)(path, data or {}, **headers)

    def test_authentication_and_role_requirements(self):
        endpoints = [
            ("get", "/api/inmuebles/mios"),
            ("get", "/api/inmuebles/home1/gestion"),
            ("patch", "/api/inmuebles/home1"),
            ("post", "/api/inmuebles/home1/pausar"),
            ("post", "/api/inmuebles/home1/reactivar"),
            ("post", "/api/inmuebles/home1/retirar"),
        ]
        for method, path in endpoints:
            # 401 sin sesión
            res = self.request(method, path, token=None)
            self.assertEqual(res.status_code, 401, f"Expected 401 for {method} {path}")

            # 403 con rol incorrecto (BUYER)
            self.profile.return_value = {"role": "BUYER", "uid": "buyer"}
            res = self.request(method, path, token="token")
            self.assertEqual(res.status_code, 403, f"Expected 403 for {method} {path}")
            self.profile.return_value = {"role": "SELLER", "uid": "seller"}

    def test_my_listings_includes_legacy_paused_and_closed_for_owner(self):
        snapshots = []
        for identifier, data in (
            ("active", {"seller_uid": "seller", "published": True}),
            ("paused", {"seller_uid": "seller", "published": False}),
            ("closed", {"seller_uid": "seller", "published": False, "availability": "CLOSED"}),
            ("other", {"seller_uid": "other", "published": False}),
        ):
            snap = MagicMock(id=identifier)
            snap.to_dict.return_value = data
            snapshots.append(snap)
        client = MagicMock()
        client.get_all.return_value = []
        with patch.object(repo, "get_app"), \
             patch.object(repo.firestore, "client", return_value=client), \
             patch.object(repo, "_listings") as listings:
            listings.return_value.stream.return_value = snapshots
            res = self.request("get", "/api/inmuebles/mios")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            {item["id"]: item["availability"] for item in res.json()["items"]},
            {"active": "ACTIVE", "paused": "PAUSED", "closed": "CLOSED"},
        )

    def test_photo_order_is_validated_and_passed_to_update(self):
        from django.test.client import encode_multipart, BOUNDARY, MULTIPART_CONTENT

        current = listing(seller_uid="seller", photos=["https://example.com/old.jpg"])
        order = [{"type": "new", "index": 0}, {"type": "existing", "index": 0}]
        def request(order_value):
            body = encode_multipart(BOUNDARY, {
                "version": "1", "existing_photos": json.dumps(current["photos"]),
                "photo_order": json.dumps(order_value), "photos": make_test_image(),
            })
            return self.client.patch("/api/inmuebles/home1", body, content_type=MULTIPART_CONTENT,
                                     HTTP_AUTHORIZATION="Bearer token")

        with patch.object(repo, "get_listing", return_value=current), \
             patch.object(repo, "update_listing_full", return_value=current) as update:
            response = request(order)
            self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual(update.call_args.kwargs["photo_order"], order)
            for invalid in (
                [{"type": "new", "index": 0}, {"type": "new", "index": 0}],
                [{"type": "new", "index": 1}, {"type": "existing", "index": 0}],
                [{"type": "new", "index": True}, {"type": "existing", "index": 0}],
            ):
                self.assertEqual(request(invalid).status_code, 400)
            self.assertEqual(update.call_count, 1)

    def test_edit_can_replace_every_existing_photo(self):
        from django.test.client import encode_multipart, BOUNDARY, MULTIPART_CONTENT

        current = listing(seller_uid="seller", photos=["old-1"], version=1)
        body = encode_multipart(BOUNDARY, {
            "version": "1", "existing_photos": "[]", "photos": make_test_image(),
            "photo_order": json.dumps([{"type": "new", "index": 0}]),
        })
        with patch.object(repo, "get_listing", return_value=current), \
             patch.object(repo, "update_listing_full", return_value=current) as update:
            response = self.client.patch("/api/inmuebles/home1", body, content_type=MULTIPART_CONTENT,
                                         HTTP_AUTHORIZATION="Bearer token")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(update.call_args.kwargs["retained_photos"], [])

    def test_mixed_photo_order_is_persisted_and_only_removed_photos_cleaned(self):
        listing_data = {"seller_uid": "seller", "published": True, "availability": "ACTIVE",
                        "photos": ["old-1", "old-2"], "version": 1}
        client = MagicMock()
        client.collection.return_value.document.return_value.get.return_value.to_dict.return_value = {}
        ref = MagicMock()
        transaction = MagicMock()
        blob = MagicMock(url="new-1")
        container = MagicMock()
        container.get_blob_client.return_value = blob
        order = [{"type": "new", "index": 0}, {"type": "existing", "index": 0}]
        with patch.object(repo, "get_container_client", return_value=container), \
             patch.object(repo, "_selection_client", return_value=client), \
             patch.object(repo, "_owned_listing", return_value=(ref, listing_data)), \
             patch.object(repo, "_run_selection_transaction", side_effect=lambda _, fn: fn(transaction)), \
             patch.object(repo, "get_listing", return_value=listing_data), \
             patch.object(repo, "_cleanup_removed_blob") as cleanup:
            repo.update_listing_full("seller", "home", {}, new_photos=[make_test_image()],
                                     retained_photos=["old-2"], expected_version=1,
                                     provided_fields=set(), photo_order=order)
        update = transaction.update.call_args.args[1]
        self.assertEqual(update["photos"], ["new-1", "old-2"])
        cleanup.assert_called_once_with("old-1")

    def test_edit_http_saves_interleaved_photos(self):
        from django.test.client import encode_multipart, BOUNDARY, MULTIPART_CONTENT

        current = listing(seller_uid="seller", photos=["old-1", "old-2"], version=1)
        transaction = MagicMock()
        client = MagicMock()
        client.collection.return_value.document.return_value.get.return_value.to_dict.return_value = {}
        container = MagicMock()
        container.get_blob_client.return_value = MagicMock(url="new-1")
        body = encode_multipart(BOUNDARY, {
            "version": "1", "title": "Título nuevo",
            "existing_photos": json.dumps(["old-2"]),
            "photo_order": json.dumps([{"type": "new", "index": 0}, {"type": "existing", "index": 0}]),
            "photos": make_test_image(),
        })
        with patch.object(repo, "get_listing", return_value=current), \
             patch.object(repo, "get_container_client", return_value=container), \
             patch.object(repo, "_selection_client", return_value=client), \
             patch.object(repo, "_owned_listing", return_value=(MagicMock(), current)), \
             patch.object(repo, "_run_selection_transaction", side_effect=lambda _, fn: fn(transaction)), \
             patch.object(repo, "_cleanup_removed_blob") as cleanup:
            response = self.client.patch("/api/inmuebles/home1", body, content_type=MULTIPART_CONTENT,
                                         HTTP_AUTHORIZATION="Bearer token")
        self.assertEqual(response.status_code, 200, response.content)
        changes = transaction.update.call_args.args[1]
        self.assertEqual(changes["title"], "Título nuevo")
        self.assertEqual(changes["photos"], ["new-1", "old-2"])
        cleanup.assert_called_once_with("old-1")

    def test_invalid_document_ids_and_not_found(self):
        for invalid_id in ("a" * 1501, ".", ".."):
            res = self.request("get", f"/api/inmuebles/{invalid_id}/gestion")
            self.assertEqual(res.status_code, 404)

        with patch.object(repo, "get_listing_for_management", side_effect=repo.ProposalNotFound):
            res = self.request("get", "/api/inmuebles/unknown/gestion")
            self.assertEqual(res.status_code, 404)

        with patch.object(repo, "pause_listing", side_effect=repo.ProposalNotFound):
            res = self.request("post", "/api/inmuebles/unknown/pausar", data={"version": 1})
            self.assertEqual(res.status_code, 404)

    def test_patch_validation_cannot_change_id_or_owner(self):
        valid_fields = {
            "title": "Nuevo piso", "street": "Calle Mayor 2", "city": "Barcelona",
            "postal_code": "08002", "description": "Bonito piso", "price": "1200.00",
            "surface": "80.00", "bedrooms": 3, "bathrooms": 2, "people": 4,
            "shared_accommodation": "No",
        }
        # Intentar cambiar ID
        res = self.request("patch", "/api/inmuebles/home1", data={**valid_fields, "id": "different"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("id", res.json().get("errors", {}))

        # Intentar cambiar propietario (seller_uid / owner)
        res = self.request("patch", "/api/inmuebles/home1", data={**valid_fields, "seller_uid": "other_seller"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("seller_uid", res.json().get("errors", {}))

    def test_patch_validation_photos_and_version(self):
        valid_fields = {
            "title": "Nuevo piso", "street": "Calle Mayor 2", "city": "Barcelona",
            "postal_code": "08002", "description": "Bonito piso", "price": "1200.00",
            "surface": "80.00", "bedrooms": 3, "bathrooms": 2, "people": 4,
            "shared_accommodation": "No",
        }
        existing_listing = {
            "id": "home1",
            "seller_uid": "seller",
            "title": "Piso original",
            "street": "Calle Antigua 1",
            "city": "Madrid",
            "postal_code": "28001",
            "description": "Descripción original",
            "price_cents": 100000,
            "surface_hundredths": 7000,
            "bedrooms": 2,
            "bathrooms": 1,
            "people": 3,
            "shared_accommodation": False,
            "photos": ["https://example.com/photo1.jpg"],
            "published": True,
            "availability": "ACTIVE",
            "version": 1,
        }
        # Fotos vacías
        res = self.request("patch", "/api/inmuebles/home1", data={**valid_fields, "photos": []})
        self.assertEqual(res.status_code, 400)

        # Versión inválida
        res = self.request("patch", "/api/inmuebles/home1", data={**valid_fields, "version": "invalido"})
        self.assertEqual(res.status_code, 400)

        # Conflicto de versión (409)
        with patch.object(repo, "get_listing", return_value=existing_listing):
            with patch.object(repo, "update_listing_full", side_effect=repo.VersionConflict):
                res = self.request("patch", "/api/inmuebles/home1", data={**valid_fields, "version": 1})
                self.assertEqual(res.status_code, 409)

        # Error interno 500 no expone secretos
        with patch.object(repo, "get_listing", return_value=existing_listing):
            with patch.object(repo, "update_listing_full", side_effect=RuntimeError("database password 123")):
                res = self.request("patch", "/api/inmuebles/home1", data={**valid_fields, "version": 1})
                self.assertEqual(res.status_code, 500)
                self.assertNotIn("password", res.content.decode())

    def test_patch_rejects_invalid_values_for_every_editable_field(self):
        valid = {
            "title": "Piso nuevo", "street": "Calle Mayor 2", "city": "Barcelona",
            "postal_code": "08002", "description": "Descripción válida",
            "price": "1200.00", "surface": "80.00", "bedrooms": 3,
            "bathrooms": 2, "people": 4, "shared_accommodation": "No",
            "version": 1,
        }
        invalid_values = {
            "title": "", "street": " ", "city": "", "postal_code": "",
            "description": "", "price": "0", "surface": "-1",
            "bedrooms": -1, "bathrooms": 0, "people": 0,
            "shared_accommodation": "quizás",
        }
        current = {
            "seller_uid": "seller", "title": "Piso original", "street": "Calle 1",
            "city": "Barcelona", "postal_code": "08001", "description": "Original",
            "price_cents": 100000, "surface_hundredths": 7000, "bedrooms": 2,
            "bathrooms": 1, "people": 3, "shared_accommodation": False,
            "photos": ["https://example.com/photo.jpg"], "version": 1,
        }
        with patch.object(repo, "get_listing", return_value=current), \
             patch.object(repo, "update_listing_full") as update:
            for field, invalid in invalid_values.items():
                with self.subTest(field=field):
                    response = self.request(
                        "patch", "/api/inmuebles/home1",
                        data={**valid, field: invalid},
                    )
                    self.assertEqual(response.status_code, 400)
                    self.assertIn(field, response.json().get("errors", {}))
            update.assert_not_called()

    def test_transition_rejects_non_positive_and_non_integer_versions(self):
        for value in (True, 0, "0", "²", None):
            with self.subTest(version=value), patch.object(repo, "pause_listing") as pause:
                response = self.request(
                    "post", "/api/inmuebles/home1/pausar", data={"version": value},
                )
                self.assertEqual(response.status_code, 400)
                pause.assert_not_called()

    def test_blob_name_validation_rejects_external_hosts(self):
        container = MagicMock(container_name="listings", url="https://azure.storage/listings")
        self.assertIsNone(repo._blob_name_for_url(
            container, "https://untrusted.example/listings/seller/photo.jpg"
        ))

    def test_blob_name_validation_supports_azurite_account_path(self):
        container = MagicMock(
            container_name="listings",
            url="http://127.0.0.1:10000/devstoreaccount1/listings",
        )
        self.assertEqual(
            repo._blob_name_for_url(
                container,
                "http://127.0.0.1:10000/devstoreaccount1/listings/seller/photo.jpg",
            ),
            "seller/photo.jpg",
        )


@skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST"), "Requiere emulador local de Firestore")
class ManagementFirestoreTests(SimpleTestCase):
    def setUp(self):
        self.assertTrue(os.environ["FIRESTORE_EMULATOR_HOST"].startswith(("127.0.0.1:", "localhost:")))
        self.db = firestore.Client(project="demo-swipehome-us4", credentials=AnonymousCredentials())
        self.addCleanup(self.db.close)
        prefix = uuid4().hex
        for name in (
            "LISTINGS", "SWIPES", "MATCHES", "NOTIFICATIONS", "PROPOSALS",
            "SELECTIONS", "PROPOSAL_REQUESTS", "SELECTION_EVENTS", "PHOTO_CLEANUP", "USERS"
        ):
            self.enterContext(patch.object(repo, name + "_COLLECTION", prefix + name))

        self.enterContext(patch("accounts.repository.get_app"))
        self.enterContext(patch("accounts.repository.firestore.client", return_value=self.db))
        self.enterContext(patch("accounts.authentication.get_app"))
        self.enterContext(patch("properties.match_service.get_app"))
        self.enterContext(
            patch("accounts.authentication.auth.verify_id_token",
                  side_effect=lambda token, **kw: {"uid": token, "auth_time": 123})
        )
        self.enterContext(patch.object(repo, "is_session_revoked", return_value=False))
        self.enterContext(
            patch.object(repo, "get_user_profile",
                         side_effect=lambda uid: {
                             "role": "SELLER" if uid.startswith("seller") else "BUYER",
                             "name": f"User {uid}", "uid": uid
                         })
        )
        self.client = Client(enforce_csrf_checks=True)

        # Mock Azure Blob container client
        self.mock_container = MagicMock()
        self.mock_container.container_name = "listings"
        self.mock_container.url = "https://azure.storage/listings"
        self.mock_blob = MagicMock()
        self.mock_blob.url = "https://azure.storage/listings/seller/mock_blob.jpg"
        self.mock_container.get_blob_client.return_value = self.mock_blob
        self.enterContext(patch.object(repo, "get_container_client", return_value=self.mock_container))

        # Crear inmueble de prueba
        self.col("LISTINGS").document("home1").create(listing(
            seller_uid="seller1",
            photos=["https://example.com/photo1.jpg", "https://example.com/photo2.jpg"],
            version=1,
            availability="ACTIVE",
        ))

    def col(self, name):
        return self.db.collection(getattr(repo, name + "_COLLECTION"))

    def auth_headers(self, uid):
        return {"HTTP_AUTHORIZATION": f"Bearer {uid}"}

    def test_ca01_my_listings_query_isolation_and_actions(self):
        # Otro vendedor con su propio inmueble
        self.col("LISTINGS").document("home_other").create(listing(
            seller_uid="seller2",
            photos=["https://example.com/other.jpg"],
            version=1,
            availability="ACTIVE",
        ))
        res = self.client.get("/api/inmuebles/mios", **self.auth_headers("seller1"))
        self.assertEqual(res.status_code, 200)
        items = res.json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["id"], "home1")
        self.assertEqual(items[0]["availability"], "ACTIVE")
        self.assertEqual(items[0]["version"], 1)
        self.assertTrue(items[0]["can_edit"])
        self.assertTrue(items[0]["can_pause"])
        self.assertFalse(items[0]["can_reactivate"])
        self.assertTrue(items[0]["can_withdraw"])
        self.assertIn("edit", items[0]["actions"])
        self.assertIn("pause", items[0]["actions"])
        self.assertIn("withdraw", items[0]["actions"])

        # Consultar detalle para gestión
        detail_res = self.client.get("/api/inmuebles/home1/gestion", **self.auth_headers("seller1"))
        self.assertEqual(detail_res.status_code, 200)
        detail = detail_res.json()
        self.assertEqual(detail["id"], "home1")
        self.assertEqual(len(detail["photos"]), 2)
        self.assertEqual(detail["version"], 1)

        # seller2 no puede gestionar home1 (404)
        alien_res = self.client.get("/api/inmuebles/home1/gestion", **self.auth_headers("seller2"))
        self.assertEqual(alien_res.status_code, 404)
        alien_edit = self.client.patch(
            "/api/inmuebles/home1", json.dumps({"title": "Ajeno", "version": 1}),
            content_type="application/json", **self.auth_headers("seller2"),
        )
        self.assertEqual(alien_edit.status_code, 404)
        self.assertEqual(self.col("LISTINGS").document("home1").get().to_dict()["version"], 1)

    def test_ca02_ca03_edit_listing_data_and_photos(self):
        edit_data = {
            "title": "Piso reformado y luminoso",
            "street": "Calle Mayor 10",
            "city": "Barcelona",
            "postal_code": "08005",
            "description": "Totalmente amueblado y reformado",
            "price": "1100.00",
            "surface": "75.00",
            "bedrooms": 3,
            "bathrooms": 2,
            "people": 4,
            "shared_accommodation": "Sí",
            "photos": ["https://example.com/photo2.jpg"],  # Retiramos photo1 y conservamos photo2
            "version": 1,
        }
        res = self.client.patch(
            "/api/inmuebles/home1",
            json.dumps(edit_data),
            content_type="application/json",
            **self.auth_headers("seller1"),
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["title"], "Piso reformado y luminoso")
        self.assertEqual(data["photos"], ["https://example.com/photo2.jpg"])
        self.assertEqual(data["version"], 2)

        # Verificar persistencia en base de datos
        snap = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(snap["title"], "Piso reformado y luminoso")
        self.assertEqual(snap["street"], "Calle Mayor 10")
        self.assertEqual(snap["city"], "Barcelona")
        self.assertEqual(snap["postal_code"], "08005")
        self.assertEqual(snap["description"], "Totalmente amueblado y reformado")
        self.assertEqual(snap["price_cents"], 110000)
        self.assertEqual(snap["surface_hundredths"], 7500)
        self.assertEqual(snap["bedrooms"], 3)
        self.assertEqual(snap["bathrooms"], 2)
        self.assertEqual(snap["people"], 4)
        self.assertTrue(snap["shared_accommodation"])
        self.assertEqual(snap["version"], 2)
        self.assertEqual(snap["photos"], ["https://example.com/photo2.jpg"])

        empty_photos = self.client.patch(
            "/api/inmuebles/home1", json.dumps({"photos": [], "version": 2}),
            content_type="application/json", **self.auth_headers("seller1"),
        )
        self.assertEqual(empty_photos.status_code, 400)
        after_empty_photos = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(after_empty_photos["version"], 2)
        self.assertEqual(after_empty_photos["photos"], ["https://example.com/photo2.jpg"])

        # Intentar editar conservando una foto ajena al anuncio -> 400
        alien_photo_data = {**edit_data, "photos": ["https://example.com/alien_photo.jpg"], "version": 2}
        res_alien = self.client.patch(
            "/api/inmuebles/home1",
            json.dumps(alien_photo_data),
            content_type="application/json",
            **self.auth_headers("seller1"),
        )
        self.assertEqual(res_alien.status_code, 400)

        # Intentar editar con versión desactualizada (enviar version 1 cuando ya es 2) -> 409
        stale_data = {**edit_data, "title": "Intento desactualizado", "version": 1}
        res_conflict = self.client.patch(
            "/api/inmuebles/home1",
            json.dumps(stale_data),
            content_type="application/json",
            **self.auth_headers("seller1"),
        )
        self.assertEqual(res_conflict.status_code, 409)

    def test_ca04_pause_and_reactivate(self):
        self.col("USERS").document("buyer_prior").set({"role": "BUYER", "name": "Buyer previo"})
        repo.record_decision("buyer_prior", "home1", "PASS", buyer_name="Buyer previo")

        # 1. Pausar anuncio activo
        res_pause = self.client.post("/api/inmuebles/home1/pausar", json.dumps({"version": 1}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_pause.status_code, 200)
        self.assertEqual(res_pause.json()["availability"], "PAUSED")
        self.assertEqual(res_pause.json()["version"], 2)

        # Reintento idéntico de pausa -> 200 idempotente
        res_pause_retry = self.client.post("/api/inmuebles/home1/pausar", json.dumps({"version": 1}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_pause_retry.status_code, 200)
        self.assertEqual(res_pause_retry.json()["availability"], "PAUSED")

        # Comprobación de que no aparece en el explorador
        self.col("USERS").document("buyer1").set({"role": "BUYER", "name": "Comprador 1"})
        res_explore = self.client.get("/api/inmuebles/explorar", **self.auth_headers("buyer1"))
        self.assertEqual(res_explore.status_code, 200)
        self.assertNotIn("home1", [item["id"] for item in res_explore.json()["items"]])

        # Intento de swipe sobre anuncio pausado -> 409 DecisionConflict
        res_swipe = self.client.post(
            "/api/inmuebles/home1/decision",
            json.dumps({"decision": "LIKE"}),
            content_type="application/json",
            **self.auth_headers("buyer1"),
        )
        self.assertEqual(res_swipe.status_code, 409)
        paused_swipes = [
            snapshot.to_dict() for snapshot in self.col("SWIPES").stream()
            if snapshot.to_dict().get("buyer_uid") == "buyer1"
            and snapshot.to_dict().get("listing_id") == "home1"
        ]
        self.assertEqual(paused_swipes, [])

        # 2. Reactivar anuncio
        res_reactivate = self.client.post("/api/inmuebles/home1/reactivar", json.dumps({"version": 2}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_reactivate.status_code, 200)
        self.assertEqual(res_reactivate.json()["availability"], "ACTIVE")
        self.assertEqual(res_reactivate.json()["version"], 3)

        # Reintento idéntico de reactivación -> 200 idempotente
        res_reactivate_retry = self.client.post("/api/inmuebles/home1/reactivar", json.dumps({"version": 2}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_reactivate_retry.status_code, 200)
        self.assertEqual(res_reactivate_retry.json()["availability"], "ACTIVE")

        # Una petición antigua de la primera pausa no puede confundirse con la
        # última pausa después de completar otra transición.
        res_pause_again = self.client.post(
            "/api/inmuebles/home1/pausar", json.dumps({"version": 3}),
            content_type="application/json", **self.auth_headers("seller1"),
        )
        self.assertEqual(res_pause_again.status_code, 200)
        stale_pause = self.client.post(
            "/api/inmuebles/home1/pausar", json.dumps({"version": 1}),
            content_type="application/json", **self.auth_headers("seller1"),
        )
        self.assertEqual(stale_pause.status_code, 409)
        stored = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(stored["availability"], "PAUSED")
        self.assertEqual(stored["version"], 4)

        # Ahora el comprador que no lo había valorado puede verlo en explorador
        # después de reactivar la vivienda de nuevo con la versión vigente.
        final_reactivate = self.client.post(
            "/api/inmuebles/home1/reactivar", json.dumps({"version": 4}),
            content_type="application/json", **self.auth_headers("seller1"),
        )
        self.assertEqual(final_reactivate.status_code, 200)
        res_explore2 = self.client.get("/api/inmuebles/explorar", **self.auth_headers("buyer1"))
        self.assertEqual(res_explore2.status_code, 200)
        self.assertIn("home1", [item["id"] for item in res_explore2.json()["items"]])
        preference_response = self.client.put(
            "/api/exploracion/filtros", json.dumps({"city": "Barcelona"}),
            content_type="application/json", **self.auth_headers("buyer1"),
        )
        self.assertEqual(preference_response.status_code, 200)
        filtered_explore = self.client.get(
            "/api/inmuebles/explorar", **self.auth_headers("buyer1"),
        )
        self.assertIn("home1", [item["id"] for item in filtered_explore.json()["items"]])
        prior_buyer_explore = self.client.get(
            "/api/inmuebles/explorar", **self.auth_headers("buyer_prior"),
        )
        self.assertNotIn("home1", [item["id"] for item in prior_buyer_explore.json()["items"]])

    def test_ca05_withdraw_listing_and_notifications(self):
        # Crear candidatos y matches previos
        self.col("USERS").document("buyer1").set({"role": "BUYER", "name": "Buyer 1"})
        self.col("USERS").document("buyer2").set({"role": "BUYER", "name": "Buyer 2"})

        # buyer1 hace LIKE -> match PENDING
        _, match1, _ = repo.record_decision("buyer1", "home1", "LIKE", buyer_name="Buyer 1")
        # buyer2 hace LIKE y seller confirma -> match CONFIRMED
        _, match2, _ = repo.record_decision("buyer2", "home1", "LIKE", buyer_name="Buyer 2")
        repo.record_seller_decision("seller1", match2["id"], "LIKE")

        # Retirar anuncio
        res_withdraw = self.client.post("/api/inmuebles/home1/retirar", json.dumps({"version": 1}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_withdraw.status_code, 200)
        self.assertEqual(res_withdraw.json()["availability"], "CLOSED")
        self.assertEqual(res_withdraw.json()["closure_reason"], "WITHDRAWN")

        # Reintento idéntico de retirada -> 200 idempotente
        res_withdraw_retry = self.client.post("/api/inmuebles/home1/retirar", json.dumps({"version": 1}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_withdraw_retry.status_code, 200)
        self.assertEqual(res_withdraw_retry.json()["availability"], "CLOSED")
        self.assertEqual(res_withdraw_retry.json()["closure_reason"], "WITHDRAWN")

        # No se puede reabrir un anuncio cerrado -> 409
        res_reopen = self.client.post("/api/inmuebles/home1/reactivar", json.dumps({"version": 2}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_reopen.status_code, 409)

        # No se puede pausar un anuncio cerrado -> 409
        res_pause_closed = self.client.post("/api/inmuebles/home1/pausar", json.dumps({"version": 2}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_pause_closed.status_code, 409)

        # Anuncio cerrado está en modo solo lectura para edición -> 409
        edit_fields = {
            "title": "Intento de edición en cerrado", "street": "Calle 1", "city": "Barcelona",
            "postal_code": "08001", "description": "Desc", "price": "900.00", "surface": "50.00",
            "bedrooms": 1, "bathrooms": 1, "people": 1, "shared_accommodation": "No", "version": 2,
        }
        res_edit_closed = self.client.patch(
            "/api/inmuebles/home1",
            json.dumps(edit_fields),
            content_type="application/json",
            **self.auth_headers("seller1"),
        )
        self.assertEqual(res_edit_closed.status_code, 409)

        # Avisos de indisponibilidad generados para buyer1 y buyer2
        notices = [s.to_dict() for s in self.col("NOTIFICATIONS").stream() if s.to_dict().get("listing_id") == "home1"]
        closed_notices = [n for n in notices if n.get("type") == "LISTING_CLOSED"]
        recipients = {n["recipient_uid"] for n in closed_notices}
        self.assertEqual(recipients, {"buyer1", "buyer2"})
        self.assertEqual(len(closed_notices), 2)
        for n in closed_notices:
            self.assertIn("Retirada por el propietario", n["message"])

        # Historial de decisiones y matches se conserva
        swipes = list(self.col("SWIPES").stream())
        self.assertGreaterEqual(len(swipes), 2)
        matches = list(self.col("MATCHES").stream())
        self.assertGreaterEqual(len(matches), 2)

        self.col("USERS").document("buyer3").set({"role": "BUYER", "name": "Buyer 3"})
        stale_card_interest = self.client.post(
            "/api/inmuebles/home1/decision", json.dumps({"decision": "LIKE"}),
            content_type="application/json", **self.auth_headers("buyer3"),
        )
        self.assertEqual(stale_card_interest.status_code, 409)
        buyer3_swipes = [
            snapshot.to_dict() for snapshot in self.col("SWIPES").stream()
            if snapshot.to_dict().get("buyer_uid") == "buyer3"
            and snapshot.to_dict().get("listing_id") == "home1"
        ]
        self.assertEqual(buyer3_swipes, [])

    def test_ca06_pending_selection_proposal_blocks_edition_and_availability(self):
        # Crear match confirmado
        self.col("USERS").document("buyer1").set({"role": "BUYER", "name": "Buyer 1"})
        _, match, _ = repo.record_decision("buyer1", "home1", "LIKE", buyer_name="Buyer 1")
        repo.record_seller_decision("seller1", match["id"], "LIKE")

        # Crear propuesta de selección PENDING
        proposal, created = repo.create_proposal("seller1", "home1", match["id"], "req-123")
        self.assertTrue(created)

        # Mientras existe propuesta pendiente, no se puede editar
        edit_fields = {
            "title": "Intento con propuesta pendiente", "street": "Calle 1", "city": "Barcelona",
            "postal_code": "08001", "description": "Desc", "price": "900.00", "surface": "50.00",
            "bedrooms": 1, "bathrooms": 1, "people": 1, "shared_accommodation": "No", "version": 1,
        }
        res_edit = self.client.patch(
            "/api/inmuebles/home1",
            json.dumps(edit_fields),
            content_type="application/json",
            **self.auth_headers("seller1"),
        )
        self.assertEqual(res_edit.status_code, 409)

        # Tampoco se puede pausar ni retirar
        res_pause = self.client.post("/api/inmuebles/home1/pausar", json.dumps({"version": 1}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_pause.status_code, 409)

        res_withdraw = self.client.post("/api/inmuebles/home1/retirar", json.dumps({"version": 1}), content_type="application/json", **self.auth_headers("seller1"))
        self.assertEqual(res_withdraw.status_code, 409)

        # En la consulta de gestión se indica has_pending_proposal: True y can_edit: False
        res_mgmt = self.client.get("/api/inmuebles/home1/gestion", **self.auth_headers("seller1"))
        self.assertEqual(res_mgmt.status_code, 200)
        self.assertTrue(res_mgmt.json()["has_pending_proposal"])
        self.assertFalse(res_mgmt.json()["can_edit"])
        self.assertEqual(res_mgmt.json()["actions"], [])

    def test_concurrent_edits_with_same_version_do_not_overwrite_silently(self):
        barrier = Barrier(2)

        def edit(field, value):
            barrier.wait(timeout=10)
            try:
                result = repo.update_listing_full(
                    "seller1", "home1", {field: value}, expected_version=1,
                    provided_fields={field},
                )
                return "saved", result
            except repo.VersionConflict:
                return "conflict", None

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(
                lambda args: edit(*args),
                (("title", "Título concurrente"), ("city", "Girona")),
            ))

        self.assertEqual(sorted(status for status, _ in results), ["conflict", "saved"])
        stored = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(stored["version"], 2)
        self.assertEqual(stored["photos"], [
            "https://example.com/photo1.jpg", "https://example.com/photo2.jpg",
        ])
        self.assertTrue(
            (stored["title"] == "Título concurrente" and stored["city"] == "Barcelona")
            or (stored["title"] == "Piso luminoso" and stored["city"] == "Girona")
        )

    def test_edit_response_keeps_its_version_if_a_later_edit_commits(self):
        def commit_later_edit(_):
            repo.update_listing_full(
                "seller1", "home1", {"city": "Girona"}, expected_version=2,
                provided_fields={"city"},
            )

        with patch.object(repo, "_cleanup_removed_blob", side_effect=commit_later_edit):
            response = repo.update_listing_full(
                "seller1", "home1", {"title": "Edición inicial"},
                retained_photos=["https://example.com/photo2.jpg"],
                expected_version=1, provided_fields={"title"},
            )

        final_listing = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(response["version"], 2)
        self.assertEqual(response["title"], "Edición inicial")
        self.assertEqual(response["city"], "Barcelona")
        self.assertEqual(final_listing["version"], 3)
        self.assertEqual(final_listing["title"], "Edición inicial")
        self.assertEqual(final_listing["city"], "Girona")

    def test_selection_acceptance_races_safely_with_edit_and_withdrawal(self):
        self.col("USERS").document("buyer1").set({"role": "BUYER", "name": "Buyer 1"})
        _, match, _ = repo.record_decision("buyer1", "home1", "LIKE", buyer_name="Buyer 1")
        repo.record_seller_decision("seller1", match["id"], "LIKE")
        proposal, created = repo.create_proposal(
            "seller1", "home1", match["id"], "race-request",
        )
        self.assertTrue(created)

        barrier = Barrier(3)

        def request(method, path, uid, data):
            barrier.wait(timeout=10)
            client = Client(enforce_csrf_checks=True)
            response = getattr(client, method)(
                path, json.dumps(data), content_type="application/json",
                HTTP_AUTHORIZATION=f"Bearer {uid}",
            )
            return response.status_code

        with ThreadPoolExecutor(max_workers=3) as pool:
            accepted = pool.submit(
                request, "post", f"/api/propuestas/{proposal['id']}/aceptar", "buyer1", {},
            )
            edited = pool.submit(
                request, "patch", "/api/inmuebles/home1", "seller1",
                {"title": "No debe persistir", "version": 1},
            )
            withdrawn = pool.submit(
                request, "post", "/api/inmuebles/home1/retirar", "seller1", {"version": 1},
            )
            statuses = accepted.result(), edited.result(), withdrawn.result()

        self.assertEqual(statuses, (200, 409, 409))
        final_listing = self.col("LISTINGS").document("home1").get().to_dict()
        final_proposal = self.col("PROPOSALS").document(proposal["id"]).get().to_dict()
        control = self.col("SELECTIONS").document("home1").get().to_dict()
        self.assertEqual(final_listing["availability"], "CLOSED")
        self.assertEqual(final_listing["closure_reason"], "RENTED")
        self.assertEqual(final_listing["version"], 2)
        self.assertEqual(final_listing["title"], "Piso luminoso")
        self.assertEqual(final_proposal["status"], "ACCEPTED")
        self.assertEqual(control["accepted_proposal_id"], proposal["id"])
        withdrawal_notices = [
            snapshot.to_dict() for snapshot in self.col("NOTIFICATIONS").stream()
            if snapshot.to_dict().get("type") == "LISTING_CLOSED"
        ]
        self.assertEqual(withdrawal_notices, [])

    def test_blob_lookup_failure_cleans_prior_upload_and_preserves_listing(self):
        first_blob = MagicMock(url="https://azure.storage/listings/seller1/first.jpg")
        self.mock_container.get_blob_client.side_effect = [
            first_blob, RuntimeError("Blob lookup failed"),
        ]
        with self.assertRaisesRegex(RuntimeError, "Blob lookup failed"):
            repo.update_listing_full(
                "seller1", "home1", {}, new_photos=[make_test_image(), make_test_image()],
                expected_version=1, provided_fields=set(),
            )

        first_blob.delete_blob.assert_called_once()
        stored = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(stored["version"], 1)
        self.assertEqual(stored["photos"], [
            "https://example.com/photo1.jpg", "https://example.com/photo2.jpg",
        ])

    def test_uncertain_commit_keeps_uploaded_photo_if_firestore_references_it(self):
        original_transaction = repo._run_selection_transaction

        def commit_then_lose_response(client, callback):
            original_transaction(client, callback)
            raise RuntimeError("Commit response lost")

        with patch.object(repo, "_run_selection_transaction", side_effect=commit_then_lose_response):
            with self.assertRaisesRegex(RuntimeError, "Commit response lost"):
                repo.update_listing_full(
                    "seller1", "home1", {"title": "Persistido"},
                    new_photos=[make_test_image()], expected_version=1,
                    provided_fields={"title"},
                )

        stored = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(stored["title"], "Persistido")
        self.assertEqual(stored["version"], 2)
        self.assertIn(self.mock_blob.url, stored["photos"])
        self.mock_blob.delete_blob.assert_not_called()

    def test_firestore_write_failure_cleans_unreferenced_upload(self):
        with self.assertRaises((TypeError, ValueError)):
            repo.update_listing_full(
                "seller1", "home1", {"title": object()},
                new_photos=[make_test_image()], expected_version=1,
                provided_fields={"title"},
            )

        stored = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(stored["title"], "Piso luminoso")
        self.assertEqual(stored["version"], 1)
        self.assertEqual(stored["photos"], [
            "https://example.com/photo1.jpg", "https://example.com/photo2.jpg",
        ])
        self.mock_blob.delete_blob.assert_called_once()

    def test_removed_photo_cleanup_is_durable_and_retryable(self):
        removed_url = "https://azure.storage/listings/seller1/removed.jpg"
        retained_url = "https://example.com/retained.jpg"
        self.col("LISTINGS").document("home1").update({"photos": [removed_url, retained_url]})
        self.mock_blob.url = removed_url
        self.mock_blob.exists.return_value = True
        self.mock_blob.delete_blob.side_effect = [RuntimeError("temporary"), None]

        repo.update_listing_full(
            "seller1", "home1", {}, retained_photos=[retained_url],
            expected_version=1, provided_fields=set(),
        )
        cleanup_ref = repo._photo_cleanup_ref(repo._selection_client(), removed_url)
        self.assertFalse(cleanup_ref.get().to_dict()["processed"])
        self.assertEqual(
            repo.process_photo_cleanup(limit=100), 1,
        )
        cleanup = cleanup_ref.get().to_dict()
        self.assertTrue(cleanup["processed"])
        self.assertEqual(cleanup["attempts"], 1)
        self.mock_blob.delete_blob.assert_called()
        stored = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(stored["photos"], [retained_url])
        self.assertEqual(stored["version"], 2)

    def test_ca09_multipart_photo_edition_and_cleanup(self):
        from django.test.client import encode_multipart, BOUNDARY, MULTIPART_CONTENT

        new_img = make_test_image("JPEG")
        form_data = {
            "title": "Piso con nueva foto",
            "street": "Calle Mayor 1",
            "city": "Barcelona",
            "postal_code": "08001",
            "description": "Descripción",
            "price": "950.00",
            "surface": "65.00",
            "bedrooms": "2",
            "bathrooms": "1",
            "people": "3",
            "shared_accommodation": "No",
            "existing_photos": "https://example.com/photo1.jpg",
            "photo_order": json.dumps([
                {"type": "new", "index": 0}, {"type": "existing", "index": 0},
            ]),
            "photos": new_img,
            "version": "1",
        }
        body = encode_multipart(BOUNDARY, form_data)
        res = self.client.patch(
            "/api/inmuebles/home1",
            body,
            content_type=MULTIPART_CONTENT,
            **self.auth_headers("seller1"),
        )
        self.assertEqual(res.status_code, 200, res.json())
        data = res.json()
        self.assertEqual(data["version"], 2)
        self.assertEqual(data["photos"], [
            "https://azure.storage/listings/seller/mock_blob.jpg",
            "https://example.com/photo1.jpg",
        ])
        stored = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(stored["photos"], data["photos"])

    def test_invalid_multipart_photo_preserves_existing_listing(self):
        from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart

        before = self.col("LISTINGS").document("home1").get().to_dict()
        invalid_photo = SimpleUploadedFile(
            "not-an-image.jpg", b"not an image", content_type="image/jpeg",
        )
        body = encode_multipart(BOUNDARY, {
            "version": "1",
            "existing_photos": "[]",
            "photos": invalid_photo,
        })
        response = self.client.patch(
            "/api/inmuebles/home1", body, content_type=MULTIPART_CONTENT,
            **self.auth_headers("seller1"),
        )

        self.assertEqual(response.status_code, 400)
        self.assertTrue(any(
            field.startswith("photos") for field in response.json()["errors"]
        ))
        after = self.col("LISTINGS").document("home1").get().to_dict()
        self.assertEqual(after["photos"], before["photos"])
        self.assertEqual(after["version"], before["version"])
