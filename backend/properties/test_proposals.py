"""US9 HTTP and transactional integration tests (loopback emulators only)."""
import json
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
from uuid import uuid4

from django.test import Client, SimpleTestCase
from django.test.client import MULTIPART_CONTENT
from firebase_admin import auth
from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore

from accounts import repository as repo
from properties.test_discovery import listing
from properties.tests import jpeg


class ProposalHttpTests(SimpleTestCase):
    def setUp(self):
        self.enterContext(patch("accounts.authentication.get_app"))
        self.verify = self.enterContext(patch("accounts.authentication.auth.verify_id_token", return_value={"uid": "seller", "auth_time": 123}))
        self.enterContext(patch.object(repo, "is_session_revoked", return_value=False))
        self.profile = self.enterContext(patch.object(repo, "get_user_profile", return_value={"role": "SELLER", "name": "Name"}))
        self.client = Client(enforce_csrf_checks=True)

    def post(self, data, path="/api/propuestas", token="token"):
        return self.client.post(path, json.dumps(data), content_type="application/json",
                                **({"HTTP_AUTHORIZATION": "Bearer " + token} if token else {}))

    def test_authentication_roles_and_cookie_does_not_authenticate(self):
        self.assertEqual(self.post({}, token=None).status_code, 401)
        self.client.cookies["sessionid"] = "fake"
        self.assertEqual(self.post({}, token=None).status_code, 401)
        self.verify.side_effect = auth.InvalidIdTokenError("invalid")
        self.assertEqual(self.post({}).status_code, 401)
        self.verify.side_effect = None
        self.profile.return_value = {"role": "BUYER"}
        self.assertEqual(self.post({}).status_code, 403)
        self.assertEqual(self.post({}, "/api/propuestas/id/cancelar").status_code, 403)
        self.profile.return_value = {"role": "SELLER"}
        self.assertEqual(self.post({}, "/api/propuestas/id/aceptar").status_code, 403)

    def test_bad_bodies_and_safe_errors(self):
        for body in ([], {}, {"listing_id": "x", "match_id": "y", "request_id": []},
                     {"listing_id": "x", "match_id": "y", "request_id": "k", "buyer_uid": "fake"}):
            self.assertEqual(self.post(body).status_code, 400)
        data = {"listing_id": "x", "match_id": "y", "request_id": "k"}
        for error, status in ((repo.ProposalNotFound(), 404), (repo.DecisionConflict(), 409), (ValueError("secret"), 500)):
            with patch.object(repo, "create_proposal", side_effect=error):
                response = self.post(data)
                self.assertEqual(response.status_code, status)
                self.assertNotIn("secret", response.content.decode())


@skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST"), "Requires local Firestore emulator")
class ProposalFirestoreTests(SimpleTestCase):
    def setUp(self):
        self.assertTrue(os.environ["FIRESTORE_EMULATOR_HOST"].startswith(("127.0.0.1:", "localhost:")))
        self.db = firestore.Client(project="demo-swipehome-us4", credentials=AnonymousCredentials())
        self.addCleanup(self.db.close)
        prefix = uuid4().hex
        for name in ("LISTINGS", "SWIPES", "MATCHES", "NOTIFICATIONS", "PROPOSALS", "SELECTIONS", "PROPOSAL_REQUESTS", "SELECTION_EVENTS", "USERS"):
            self.enterContext(patch.object(repo, name + "_COLLECTION", prefix + name))
        self.enterContext(patch("accounts.repository.get_app"))
        self.enterContext(patch("accounts.repository.firestore.client", return_value=self.db))
        self.enterContext(patch("accounts.authentication.get_app"))
        self.enterContext(patch("properties.match_service.get_app"))
        self.enterContext(patch("accounts.authentication.auth.verify_id_token", side_effect=lambda token, **kw: {"uid": token, "auth_time": 123}))
        self.enterContext(patch.object(repo, "is_session_revoked", return_value=False))
        self.enterContext(patch.object(repo, "get_user_profile", side_effect=lambda uid: {"role": "SELLER" if uid.startswith("seller") else "BUYER", "name": "Name", "uid": uid}))
        self.client = Client(enforce_csrf_checks=True)
        self.col("LISTINGS").document("home").create(listing(seller_uid="seller"))
        self.match = self.candidate("buyer", confirm=True)

    def col(self, name):
        return self.db.collection(getattr(repo, name + "_COLLECTION"))

    def candidate(self, uid, confirm=False, home="home"):
        self.col("USERS").document(uid).set({"role": "BUYER", "name": uid})
        _, match, _ = repo.record_decision(uid, home, "LIKE", buyer_name=uid)
        if confirm:
            repo.record_seller_decision("seller", match["id"], "LIKE")
        return match["id"]

    def create(self, key="request", match=None, home="home", uid="seller"):
        return repo.create_proposal(uid, home, match or self.match, key)

    def resolve(self, proposal, status="ACCEPTED", uid="buyer"):
        return repo.resolve_proposal(uid, "SELLER" if status == "CANCELLED" else "BUYER", proposal["id"], status)

    def request(self, method, path, uid="seller", data=None):
        return getattr(self.client, method)(path, json.dumps(data) if data is not None else None,
                    content_type="application/json", HTTP_AUTHORIZATION="Bearer " + uid) if method != "get" else self.client.get(path, HTTP_AUTHORIZATION="Bearer " + uid)

    def test_accept_closes_preserves_matches_other_homes_and_notifies_privately(self):
        self.candidate("other")
        self.candidate("confirmed", confirm=True)
        self.col("LISTINGS").document("elsewhere").create(listing(seller_uid="seller"))
        other_home = self.candidate("buyer", home="elsewhere", confirm=True)
        proposal, created = self.create()
        self.assertTrue(created)
        self.assertEqual(repo.listing_availability(repo.get_listing("home")), "ACTIVE")
        self.resolve(proposal)
        self.assertEqual(repo.get_listing("home")["closure_reason"], "Alquiler acordado")
        self.assertEqual(repo.get_listing("home")["people"], 3)
        self.assertEqual(repo.get_filter_cities(), ["Barcelona"])
        self.assertEqual(self.col("MATCHES").document(other_home).get().to_dict()["status"], "CONFIRMED")
        self.assertEqual(self.col("MATCHES").document(self.match).get().to_dict()["status"], "CONFIRMED")
        self.assertEqual(repo.get_pending_listings("new", limit=10)[0]["id"], "elsewhere")
        with self.assertRaises(repo.DecisionConflict):
            repo.record_decision("new", "home", "LIKE", buyer_name="New")
        with self.assertRaises(repo.DecisionConflict):
            repo.record_seller_decision("seller", repo.decision_key("other", "home"), "LIKE")
        notices = [s.to_dict() for s in self.col("NOTIFICATIONS").stream() if s.to_dict()["type"] == "LISTING_CLOSED"]
        self.assertEqual({n["recipient_uid"] for n in notices}, {"other", "confirmed"})
        for notice in notices:
            self.assertFalse({"buyer_uid", "buyer_name", "match_id", "proposal_id", "selected_buyer_uid"} & set(notice))
        count = len(list(self.col("NOTIFICATIONS").stream()))
        self.resolve(proposal)
        repeated, created = self.create()
        self.assertFalse(created)
        self.assertEqual(repeated["status"], "ACCEPTED")
        self.assertEqual(count, len(list(self.col("NOTIFICATIONS").stream())))
        with self.assertRaises(repo.DecisionConflict):
            self.create("new")

    def test_reject_cancel_and_paused_release_lock(self):
        repo.update_listing("seller", "home", {"availability": "PAUSED"})
        for status, uid in (("REJECTED", "buyer"), ("CANCELLED", "seller")):
            proposal, _ = self.create(status)
            for change in ({"title": "changed"}, {"availability": "ACTIVE"}):
                with self.assertRaises(repo.DecisionConflict):
                    repo.update_listing("seller", "home", change)
            self.assertEqual(self.resolve(proposal, status, uid)["status"], status)
            self.resolve(proposal, status, uid)
            self.assertEqual(repo.listing_availability(repo.get_listing("home")), "PAUSED")
            current_version = repo.get_listing("home").get("edit_version", 1)
            repo.update_listing("seller", "home", {
                "title": "Updated", "expected_version": current_version,
            })
        with self.assertRaises(repo.DecisionConflict):
            self.resolve(proposal)
        self.assertEqual(len(list(self.col("PROPOSALS").stream())), 2)

    def test_ownership_query_detail_resolution_and_idempotency_content(self):
        proposal, _ = self.create()
        for uid, role in (("seller-other", "SELLER"), ("buyer-other", "BUYER")):
            self.assertEqual(repo.get_proposals(uid, role, limit=10), [])
            with self.assertRaises(repo.ProposalNotFound):
                repo.get_proposal(uid, role, proposal["id"])
            with self.assertRaises(repo.ProposalNotFound):
                repo.resolve_proposal(uid, role, proposal["id"], "CANCELLED" if role == "SELLER" else "ACCEPTED")
        for uid in ("seller", "buyer"):
            response = self.request("get", "/api/propuestas/" + proposal["id"], uid)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["listing"]["price"], "950.50")
            self.assertEqual(response.json()["seller"], {"id": "seller", "name": "Name"})
            self.assertEqual(len(self.request("get", "/api/propuestas", uid).json()["items"]), 1)
        self.assertEqual(self.request("get", "/api/propuestas/" + proposal["id"], "buyer-other").status_code, 404)
        other = self.candidate("other", confirm=True)
        with self.assertRaises(repo.DecisionConflict):
            self.create(match=other)
        with self.assertRaises(repo.ProposalNotFound):
            self.create(uid="seller-other")

    def race(self, *operations):
        barrier = Barrier(len(operations))
        def run(operation):
            barrier.wait(timeout=10)
            try:
                return operation()
            except repo.DecisionConflict:
                return "conflict"
        with ThreadPoolExecutor(max_workers=len(operations)) as pool:
            return list(pool.map(run, operations))

    def test_concurrent_creations_and_accept_cancel(self):
        results = self.race(lambda: self.create("a"), lambda: self.create("b"))
        self.assertEqual(results.count("conflict"), 1)
        proposal = next(r[0] for r in results if r != "conflict")
        results = self.race(lambda: self.resolve(proposal), lambda: self.resolve(proposal, "CANCELLED", "seller"))
        self.assertEqual(results.count("conflict"), 1)
        final = self.col("PROPOSALS").document(proposal["id"]).get().to_dict()
        self.assertIn(final["status"], {"ACCEPTED", "CANCELLED"})
        self.assertEqual(repo.listing_availability(repo.get_listing("home")) == "CLOSED", final["status"] == "ACCEPTED")

    def test_close_races_with_interest_and_match_confirmation(self):
        other = self.candidate("other")
        proposal, _ = self.create()
        self.race(lambda: self.resolve(proposal), lambda: repo.record_decision("new", "home", "LIKE", buyer_name="New"),
                  lambda: repo.record_seller_decision("seller", other, "LIKE"))
        self.assertEqual(repo.listing_availability(repo.get_listing("home")), "CLOSED")
        recipients = {s.to_dict()["recipient_uid"] for s in self.col("NOTIFICATIONS").stream() if s.to_dict()["type"] == "LISTING_CLOSED"}
        self.assertIn("other", recipients)
        if self.col("MATCHES").document(repo.decision_key("new", "home")).get().exists:
            self.assertIn("new", recipients)

    def test_notification_failure_rolls_back_all_acceptance_writes(self):
        proposal, _ = self.create()
        original = repo._proposal_notice
        def fail(tx, client, event, kind, *args):
            original(tx, client, event, kind, *args)
            if kind == "LISTING_CLOSED":
                raise RuntimeError("simulated write failure")
        self.candidate("other")
        with patch.object(repo, "_proposal_notice", side_effect=fail):
            with self.assertRaises(RuntimeError):
                self.resolve(proposal)
        self.assertEqual(self.col("PROPOSALS").document(proposal["id"]).get().to_dict()["status"], "PENDING")
        self.assertEqual(repo.listing_availability(repo.get_listing("home")), "ACTIVE")
        self.assertEqual(self.col("SELECTIONS").document("home").get().to_dict()["pending_proposal_id"], proposal["id"])
        self.resolve(proposal)
        self.assertEqual(len([s for s in self.col("NOTIFICATIONS").stream() if s.to_dict()["type"] == "LISTING_CLOSED"]), 1)

    def test_http_creation_resolution_codes_and_mutation_lock(self):
        data = {"listing_id": "home", "match_id": self.match, "request_id": "http"}
        response = self.request("post", "/api/propuestas", data=data)
        self.assertEqual(response.status_code, 201)
        self.assertEqual(self.request("post", "/api/propuestas", data=data).status_code, 200)
        proposal_id = response.json()["id"]
        edit = {"title": "Changed", "street": "Street", "city": "Barcelona", "postal_code": "08001", "description": "Description", "price": "950.50", "surface": "65.50", "bedrooms": 2, "bathrooms": 1, "people": 3, "shared_accommodation": "No", "expected_version": 1}
        self.assertEqual(self.request("patch", "/api/inmuebles/home", data=edit).status_code, 409)
        self.assertEqual(self.request("put", "/api/inmuebles/home/disponibilidad", data={"availability": "PAUSED"}).status_code, 409)
        path = "/api/propuestas/" + proposal_id + "/rechazar"
        self.assertEqual(self.request("post", path, "buyer", {}).status_code, 200)
        self.assertEqual(self.request("post", path, "buyer", {}).status_code, 200)
        self.assertEqual(self.request("patch", "/api/inmuebles/home", data=edit).status_code, 200)
        self.assertEqual(self.request("put", "/api/inmuebles/home/disponibilidad", data={"availability": "PAUSED"}).status_code, 200)
        self.assertEqual(self.request("post", "/api/propuestas/" + proposal_id + "/aceptar", "buyer", {}).status_code, 409)

    def test_edit_validation_photos_versions_pause_reactivation_and_withdrawal(self):
        edit = {"title": "Changed", "street": "Street", "city": "Barcelona", "postal_code": "08001",
                "description": "Description", "price": "950.50", "surface": "65.50",
                "bedrooms": 2, "bathrooms": 1, "people": 3, "shared_accommodation": "No",
                "expected_version": 1}
        self.assertEqual(self.request("get", "/api/inmuebles", uid="seller-other").json()["properties"], [])
        foreign_edit = self.request("patch", "/api/inmuebles/home", uid="seller-other",
                                    data={**edit, "title": "Intrusion"})
        self.assertEqual(foreign_edit.status_code, 404)
        self.assertEqual(self.request("delete", "/api/inmuebles/home", uid="seller-other").status_code, 404)
        self.assertEqual(repo.get_listing("home")["title"], "Piso luminoso")
        invalid_values = {
            "title": "", "street": "", "city": "", "postal_code": "", "description": "",
            "price": "-1", "surface": "0", "bedrooms": -1, "bathrooms": 0,
            "people": "no", "shared_accommodation": "unknown",
        }
        original = repo.get_listing("home")
        for field, value in invalid_values.items():
            invalid = {**edit, field: value}
            response = self.request("patch", "/api/inmuebles/home", data=invalid)
            self.assertEqual(response.status_code, 400, field)
            self.assertEqual(repo.get_listing("home"), original, field)
        first = self.request("patch", "/api/inmuebles/home", data=edit)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json()["edit_version"], 2)
        refreshed = Client(enforce_csrf_checks=True).get(
            "/api/inmuebles", HTTP_AUTHORIZATION="Bearer seller")
        self.assertEqual(refreshed.status_code, 200)
        saved = next(row for row in refreshed.json()["properties"] if row["id"] == "home")
        self.assertEqual(saved["title"], "Changed")
        self.assertEqual(saved["edit_version"], 2)
        stale = self.request("patch", "/api/inmuebles/home", data={**edit, "title": "Stale", "expected_version": 1})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(repo.get_listing("home")["title"], "Changed")

        photos = list(repo.get_listing("home")["photos"])
        reordered = self.request("patch", "/api/inmuebles/home",
                                 data={"photos": list(reversed(photos)), "expected_version": 2})
        self.assertEqual(reordered.status_code, 200)
        self.assertEqual(repo.get_listing("home")["photos"], list(reversed(photos)))
        self.assertEqual(self.request("patch", "/api/inmuebles/home",
                                     data={"photos": [], "expected_version": 3}).status_code, 400)

        self.assertEqual(self.request("put", "/api/inmuebles/home/disponibilidad",
                                      data={"availability": "PAUSED"}).status_code, 200)
        self.assertNotIn("home", [row["id"] for row in self.request(
            "get", "/api/inmuebles/explorar", uid="new").json()["items"]])
        with self.assertRaises(repo.DecisionConflict):
            repo.record_decision("old-buyer", "home", "LIKE", buyer_name="Old")
        self.assertEqual(self.request("put", "/api/inmuebles/home/disponibilidad",
                                      data={"availability": "ACTIVE"}).status_code, 200)
        self.assertEqual(repo.listing_availability(repo.get_listing("home")), "ACTIVE")
        self.assertIn("home", [row["id"] for row in self.request(
            "get", "/api/inmuebles/explorar", uid="new").json()["items"]])

        direct = self.request("delete", "/api/inmuebles/home")
        self.assertEqual(direct.status_code, 200)
        self.assertEqual(repo.listing_availability(repo.get_listing("home")), "CLOSED")
        withdrawal_notices = [row.to_dict() for row in self.col("NOTIFICATIONS").stream()
                              if row.to_dict()["type"] == "LISTING_WITHDRAWN"]
        self.assertEqual([notice["recipient_uid"] for notice in withdrawal_notices], ["buyer"])
        repeated = self.request("delete", "/api/inmuebles/home")
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(len([row for row in self.col("NOTIFICATIONS").stream()
                              if row.to_dict()["type"] == "LISTING_WITHDRAWN"]), 1)
        with self.assertRaises(repo.DecisionConflict):
            repo.record_decision("late-buyer", "home", "LIKE", buyer_name="Late")
        self.assertTrue(self.col("MATCHES").document(self.match).get().exists)

    def test_withdrawal_notice_failure_rolls_back_and_retry_is_idempotent(self):
        self.candidate("other")
        with patch.object(repo, "_listing_status_notices", side_effect=RuntimeError("notice failure")):
            with self.assertRaises(RuntimeError):
                repo.withdraw_listing("seller", "home")
        self.assertEqual(repo.listing_availability(repo.get_listing("home")), "ACTIVE")
        self.assertEqual([row for row in self.col("NOTIFICATIONS").stream()
                          if row.to_dict()["type"] == "LISTING_WITHDRAWN"], [])
        repo.withdraw_listing("seller", "home")
        repo.withdraw_listing("seller", "home")
        notices = [row.to_dict() for row in self.col("NOTIFICATIONS").stream()
                   if row.to_dict()["type"] == "LISTING_WITHDRAWN"]
        self.assertEqual({notice["recipient_uid"] for notice in notices}, {"buyer", "other"})

    def test_photo_replacement_removal_failure_cleanup_and_invalid_upload(self):
        stored = []
        deleted = []
        class Blob:
            def __init__(self, name):
                self.name = name
                self.url = "https://storage.invalid/listings/" + name
            def upload_blob(self, *args, **kwargs):
                stored.append(self.name)
            def delete_blob(self):
                deleted.append(self.name)
        class Container:
            def get_blob_client(self, name):
                return Blob(name)

        old = ["https://storage.invalid/listings/seller/old-1.jpg",
               "https://storage.invalid/listings/seller/old-2.jpg"]
        self.col("LISTINGS").document("home").update({"photos": old})
        multipart = {"expected_version": "1", "keep": json.dumps(old[1:]),
                     "photos": jpeg("added.jpg")}
        with patch("accounts.repository.get_container_client") as storage:
            foreign = self.client.post("/api/inmuebles/home/fotografias",
                {"expected_version": "1", "photos": jpeg("foreign.jpg")},
                content_type=MULTIPART_CONTENT, HTTP_AUTHORIZATION="Bearer seller-other")
        self.assertEqual(foreign.status_code, 404)
        storage.assert_not_called()
        with patch("accounts.repository.get_container_client", return_value=Container()):
            response = self.client.post("/api/inmuebles/home/fotografias",
                                       multipart, content_type=MULTIPART_CONTENT,
                                       HTTP_AUTHORIZATION="Bearer seller")
            self.assertEqual(response.status_code, 200, response.content)
            saved = repo.get_listing("home")
            self.assertEqual(saved["photos"][0], old[1])
            self.assertTrue(saved["photos"][1].endswith(stored[0]))
            self.assertEqual(deleted, ["seller/old-1.jpg"])

            before_failure = repo.get_listing("home")
            with patch.object(repo, "_run_selection_transaction",
                              side_effect=RuntimeError("database write failed")):
                failed_commit = self.client.post("/api/inmuebles/home/fotografias",
                    {"expected_version": str(before_failure["edit_version"]),
                     "photos": jpeg("retry.jpg")}, content_type=MULTIPART_CONTENT,
                    HTTP_AUTHORIZATION="Bearer seller")
            self.assertEqual(failed_commit.status_code, 500)
            self.assertEqual(repo.get_listing("home")["photos"], before_failure["photos"])
            self.assertIn(stored[-1], deleted)

            retried = self.client.post("/api/inmuebles/home/fotografias",
                {"expected_version": str(before_failure["edit_version"]),
                 "photos": jpeg("retry.jpg")}, content_type=MULTIPART_CONTENT,
                HTTP_AUTHORIZATION="Bearer seller")
            self.assertEqual(retried.status_code, 200)
            saved = repo.get_listing("home")

            original_transaction = repo._run_selection_transaction
            def commit_then_lose_response(*args, **kwargs):
                original_transaction(*args, **kwargs)
                raise RuntimeError("response lost after commit")
            saved_blob_count = len(stored)
            with patch.object(repo, "_run_selection_transaction", side_effect=commit_then_lose_response):
                recovered = self.client.post("/api/inmuebles/home/fotografias",
                    {"expected_version": str(saved["edit_version"]),
                     "photos": jpeg("committed.jpg")}, content_type=MULTIPART_CONTENT,
                    HTTP_AUTHORIZATION="Bearer seller")
            self.assertEqual(recovered.status_code, 200)
            committed_url = repo.get_listing("home")["photos"][-1]
            self.assertTrue(committed_url.endswith(stored[saved_blob_count]))
            self.assertNotIn(stored[saved_blob_count], deleted)
            saved = repo.get_listing("home")

            before = dict(saved)
            failed_blob = Blob("seller/orphan")
            failed_blob.upload_blob = lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("upload failed"))
            container = Container()
            container.get_blob_client = lambda name: failed_blob
            with patch("accounts.repository.get_container_client", return_value=container):
                failed = self.client.post("/api/inmuebles/home/fotografias",
                    {"expected_version": str(saved["edit_version"]), "photos": jpeg("fail.jpg")},
                    content_type=MULTIPART_CONTENT,
                    HTTP_AUTHORIZATION="Bearer seller")
            self.assertEqual(failed.status_code, 500)
            self.assertEqual(repo.get_listing("home")["photos"], before["photos"])

            invalid = self.client.post("/api/inmuebles/home/fotografias",
                {"expected_version": str(saved["edit_version"]), "keep": "[]", "photos": jpeg("bad.gif")},
                content_type=MULTIPART_CONTENT,
                HTTP_AUTHORIZATION="Bearer seller")
            self.assertEqual(invalid.status_code, 400)
            self.assertEqual(repo.get_listing("home")["photos"], before["photos"])

    def test_edit_and_withdraw_race_keeps_one_consistent_final_state(self):
        edit = {"title": "Race winner", "street": "Street", "city": "Barcelona",
                "postal_code": "08001", "description": "Description", "price": "950.50",
                "surface": "65.50", "bedrooms": 2, "bathrooms": 1, "people": 3,
                "shared_accommodation": "No", "expected_version": 1}
        results = self.race(
            lambda: repo.update_listing("seller", "home", dict(edit)),
            lambda: repo.withdraw_listing("seller", "home"),
        )
        listing = repo.get_listing("home")
        self.assertIn(repo.listing_availability(listing), {"ACTIVE", "CLOSED"})
        if repo.listing_availability(listing) == "ACTIVE":
            self.assertEqual(listing["title"], "Race winner")
        else:
            self.assertEqual(listing["closure_reason"], "Retirada por el vendedor")

    def test_two_concurrent_edits_with_same_version_do_not_overwrite(self):
        def change(title):
            return repo.update_listing("seller", "home", {
                "title": title, "expected_version": 1,
            })
        results = self.race(lambda: change("First"), lambda: change("Second"))
        self.assertEqual(results.count("conflict"), 1)
        final = repo.get_listing("home")
        self.assertIn(final["title"], {"First", "Second"})
        self.assertEqual(final["edit_version"], 2)

    def test_selection_edit_and_withdraw_race_preserves_atomic_closure(self):
        proposal, _ = self.create()
        edit = {"title": "Concurrent edit", "expected_version": 1}
        results = self.race(
            lambda: self.resolve(proposal),
            lambda: repo.update_listing("seller", "home", edit),
            lambda: repo.withdraw_listing("seller", "home"),
        )
        self.assertEqual(results.count("conflict"), 2)
        final_proposal = self.col("PROPOSALS").document(proposal["id"]).get().to_dict()
        self.assertEqual(final_proposal["status"], "ACCEPTED")
        self.assertEqual(repo.listing_availability(repo.get_listing("home")), "CLOSED")
        self.assertEqual(self.col("SELECTIONS").document("home").get().to_dict()["accepted_proposal_id"],
                         proposal["id"])


    def test_creation_notice_failure_and_same_key_race(self):
        with patch.object(repo, "_proposal_notice", side_effect=RuntimeError("failure")):
            with self.assertRaises(RuntimeError):
                self.create()
        self.assertEqual(list(self.col("PROPOSALS").stream()), [])
        self.assertEqual(list(self.col("PROPOSAL_REQUESTS").stream()), [])
        results = self.race(lambda: self.create(), lambda: self.create())
        self.assertEqual(sorted(r[1] for r in results), [False, True])
        self.assertEqual(len(list(self.col("PROPOSALS").stream())), 1)

    def test_history_pagination_and_notice_read_contract(self):
        for i in range(3):
            proposal, _ = self.create(str(i))
            self.resolve(proposal, "REJECTED")
        response = self.client.get("/api/propuestas?limit=2", HTTP_AUTHORIZATION="Bearer buyer")
        self.assertEqual(response.status_code, 200)
        first = response.json()
        next_page = self.client.get("/api/propuestas", {"limit": 2, "cursor": first["next_cursor"]}, HTTP_AUTHORIZATION="Bearer buyer")
        self.assertEqual(len(first["items"]), 2)
        self.assertEqual(len(next_page.json()["items"]), 1)
        self.assertEqual(len({r["id"] for r in first["items"] + next_page.json()["items"]}), 3)
        self.assertEqual(self.client.get("/api/propuestas", {"cursor": first["next_cursor"]}, HTTP_AUTHORIZATION="Bearer seller").status_code, 400)
        # New HTTP client/session still reads persistent proposals.
        fresh_client = Client(enforce_csrf_checks=True)
        self.assertEqual(len(fresh_client.get("/api/propuestas", HTTP_AUTHORIZATION="Bearer buyer").json()["items"]), 3)
        notices = fresh_client.get("/api/notificaciones", HTTP_AUTHORIZATION="Bearer buyer").json()["items"]
        self.assertEqual(len(notices), 3)
        self.assertTrue(all(n["listing"]["id"] == "home" for n in notices))

    def test_missing_recipient_profile_is_not_a_valid_candidate(self):
        self.col("USERS").document("buyer").delete()
        with self.assertRaises(repo.ProposalNotFound):
            self.create()

    def test_nonconfirmed_match_and_cross_listing_are_rejected(self):
        pending = self.candidate("pending")
        with self.assertRaises(repo.DecisionConflict):
            self.create(match=pending)
        self.col("LISTINGS").document("other-home").create(listing(seller_uid="seller"))
        with self.assertRaises(repo.ProposalNotFound):
            self.create(home="other-home")

    def test_matches_remain_visible_with_closed_availability(self):
        proposal, _ = self.create()
        self.resolve(proposal)
        for uid in ("buyer", "seller"):
            response = self.request("get", "/api/matches", uid)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["items"][0]["listing"]["availability"], "CLOSED")
            self.assertEqual(response.json()["items"][0]["status"], "CONFIRMED")


    def test_durable_batches_resume_after_partial_delivery_without_duplicates(self):
        self.candidate("other-one")
        self.candidate("other-two", confirm=True)
        proposal, _ = self.create()
        with patch.object(repo, "INLINE_CLOSURE_NOTICE_LIMIT", 1), patch.object(repo, "CLOSURE_EVENT_BATCH_SIZE", 1):
            with patch.object(repo, "process_selection_notifications", side_effect=RuntimeError("worker unavailable")):
                self.resolve(proposal)
        self.assertEqual(repo.listing_availability(repo.get_listing("home")), "CLOSED")
        self.assertEqual(len(list(self.col("SELECTION_EVENTS").stream())), 2)
        self.assertEqual(repo.process_selection_notifications(limit=1), 1)
        with patch.object(repo, "_proposal_notice", side_effect=RuntimeError("delivery failure")):
            with self.assertRaises(RuntimeError):
                repo.process_selection_notifications()
        self.assertEqual(len([s for s in self.col("NOTIFICATIONS").stream() if s.to_dict()["type"] == "LISTING_CLOSED"]), 1)
        self.assertEqual(repo.process_selection_notifications(), 1)
        self.assertEqual(repo.process_selection_notifications(), 0)
        notices = [s.to_dict() for s in self.col("NOTIFICATIONS").stream() if s.to_dict()["type"] == "LISTING_CLOSED"]
        self.assertEqual(len(notices), 2)
        self.assertEqual({n["recipient_uid"] for n in notices}, {"other-one", "other-two"})

    def test_event_persistence_failure_rolls_back_acceptance(self):
        self.candidate("other")
        proposal, _ = self.create()
        with patch.object(repo, "_closure_notices", side_effect=RuntimeError("event failure")):
            with self.assertRaises(RuntimeError):
                self.resolve(proposal)
        self.assertEqual(self.col("PROPOSALS").document(proposal["id"]).get().to_dict()["status"], "PENDING")
        self.assertEqual(repo.listing_availability(repo.get_listing("home")), "ACTIVE")


@skipUnless(os.environ.get("FIREBASE_AUTH_EMULATOR_HOST") and os.environ.get("FIRESTORE_EMULATOR_HOST"), "Requires both local emulators")
class ProposalRealAuthTests(SimpleTestCase):
    def test_logout_reauthentication_persistence_and_direct_client_denial(self):
        import time
        import requests
        from firebase_admin import initialize_app, delete_app
        for env in ("FIREBASE_AUTH_EMULATOR_HOST", "FIRESTORE_EMULATOR_HOST"):
            self.assertTrue(os.environ[env].startswith(("localhost:", "127.0.0.1:")))
        app = initialize_app(options={"projectId": "demo-swipehome-us4"}, name="us9-" + uuid4().hex)
        self.addCleanup(delete_app, app)
        db = firestore.Client(project="demo-swipehome-us4", credentials=AnonymousCredentials())
        self.addCleanup(db.close)
        prefix = uuid4().hex
        for name in ("LISTINGS", "SWIPES", "MATCHES", "NOTIFICATIONS", "PROPOSALS", "SELECTIONS", "PROPOSAL_REQUESTS", "SELECTION_EVENTS", "USERS"):
            self.enterContext(patch.object(repo, name + "_COLLECTION", prefix + name))
        self.enterContext(patch("accounts.repository.get_app", return_value=app))
        self.enterContext(patch("accounts.authentication.get_app", return_value=app))
        self.enterContext(patch("accounts.repository.firestore.client", return_value=db))
        password = "Test password 123456!"
        accounts = {}
        for role in ("SELLER", "BUYER"):
            user = auth.create_user(email=role.lower() + prefix + "@example.com", password=password, display_name=role, app=app)
            self.addCleanup(auth.delete_user, user.uid, app=app)
            repo.create_user_profile(user.uid, name=role, email=user.email, role=role)
            accounts[role] = user
        def login(role):
            response = requests.post("http://" + os.environ["FIREBASE_AUTH_EMULATOR_HOST"] + "/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword",
                params={"key": "demo-key"}, json={"email": accounts[role].email, "password": password, "returnSecureToken": True}, timeout=10)
            self.assertEqual(response.status_code, 200)
            return response.json()["idToken"]
        buyer, seller = accounts["BUYER"].uid, accounts["SELLER"].uid
        db.collection(repo.LISTINGS_COLLECTION).document("home").create(listing(seller_uid=seller))
        _, match, _ = repo.record_decision(buyer, "home", "LIKE", buyer_name="BUYER")
        repo.record_seller_decision(seller, match["id"], "LIKE")
        token = login("SELLER")
        client = Client(enforce_csrf_checks=True)
        response = client.post("/api/propuestas", json.dumps({"listing_id": "home", "match_id": match["id"], "request_id": "real-auth"}), content_type="application/json", HTTP_AUTHORIZATION="Bearer " + token)
        self.assertEqual(response.status_code, 201, response.content)
        proposal_id = response.json()["id"]
        token = login("BUYER")
        headers = {"HTTP_AUTHORIZATION": "Bearer " + token}
        self.assertEqual(client.get("/api/propuestas/" + proposal_id, **headers).status_code, 200)
        self.assertEqual(client.post("/api/auth/logout", **headers).status_code, 204)
        self.assertEqual(client.get("/api/propuestas/" + proposal_id, **headers).status_code, 401)
        time.sleep(1.05)
        token = login("BUYER")
        response = Client().get("/api/propuestas/" + proposal_id, HTTP_AUTHORIZATION="Bearer " + token)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "PENDING")
        # Even an authenticated client cannot bypass the Admin-only backend.
        base = "http://" + os.environ["FIRESTORE_EMULATOR_HOST"] + "/v1/projects/demo-swipehome-us4/databases/(default)/documents/"
        for collection, identifier in ((repo.PROPOSALS_COLLECTION, proposal_id), (repo.SELECTIONS_COLLECTION, "home"),
                                       (repo.LISTINGS_COLLECTION, "home"), (repo.MATCHES_COLLECTION, match["id"]),
                                       (repo.SWIPES_COLLECTION, match["id"])):
            url = base + collection + "/" + identifier
            for method in (requests.get, requests.patch):
                response = method(url, headers={"Authorization": "Bearer " + token}, timeout=10)
                self.assertEqual(response.status_code, 403, response.text)
