"""US9: selección definitiva. Identidad y roles desde Firebase verificado."""
import json
import logging
from functools import wraps

from django.http import JsonResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_http_methods

from accounts import repository
from accounts.authentication import firebase_role
from accounts.pagination import InvalidQuery, page_result, parse_query, timestamp, valid_document_id
from .serialization import listing_item
from .validation import validate_property, FIELD_ALIASES, photo_uploads, validate_photos

logger = logging.getLogger(__name__)
SALT = "properties.proposals.v1"


def payload(data):
    return {k: timestamp(v) if k in {"created_at", "resolved_at"} and v else v
            for k, v in data.items() if k in {
                "id", "listing_id", "match_id", "status", "created_at", "resolved_at", "resolved_by", "request_id"}}


class InvalidInput(ValueError):
    pass


def guarded(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        try:
            return view(*args, **kwargs)
        except repository.ProposalNotFound:
            return JsonResponse({"error": "Recurso no encontrado."}, status=404)
        except repository.DecisionConflict:
            return JsonResponse({"error": "La operación es incompatible con el estado actual."}, status=409)
        except repository.InvalidListing:
            return JsonResponse({"error": "Las fotografías o los datos del anuncio no son válidos."}, status=400)
        except (InvalidInput, InvalidQuery):
            return JsonResponse({"error": "Los datos no son válidos."}, status=400)
        except Exception as error:
            logger.error("Falló la operación de selección (%s).", type(error).__name__)
            return JsonResponse({"error": "No se pudo completar la operación."}, status=500)
    return wrapped


def body(request, fields):
    if request.content_type != "application/json":
        raise InvalidInput()
    try:
        data = json.loads(request.body)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise InvalidInput() from None
    if not isinstance(data, dict) or set(data) != set(fields):
        raise InvalidInput()
    return data


@never_cache
@require_http_methods(["GET", "POST"])
@firebase_role("BUYER", "SELLER")
@guarded
def proposals(request):
    user = request.user
    if request.method == "GET":
        limit, position = parse_query(request.GET, user.uid, salt=SALT + user.role)
        records = repository.get_proposals(user.uid, user.role, limit=limit + 1, position=position)
        return JsonResponse(page_result([payload(r) for r in records], limit, user.uid, salt=SALT + user.role))
    if user.role != "SELLER":
        return JsonResponse({"error": "Solo el vendedor puede proponer."}, status=403)
    data = body(request, {"listing_id", "match_id", "request_id"})
    if not all(valid_document_id(data[k]) for k in data) or len(data["request_id"]) > 128:
        raise InvalidInput()
    result, created = repository.create_proposal(user.uid, **data)
    return JsonResponse(payload(result), status=201 if created else 200)


@never_cache
@require_http_methods(["GET"])
@firebase_role("BUYER", "SELLER")
@guarded
def proposal_detail(request, proposal_id):
    if not valid_document_id(proposal_id):
        raise repository.ProposalNotFound()
    data, listing = repository.get_proposal(request.user.uid, request.user.role, proposal_id)
    seller = repository.get_user_profile(data["seller_uid"])
    result = payload(data)
    result["listing"] = {**listing_item(data["listing_id"], listing),
                         "availability": repository.listing_availability(listing),
                         "closure_reason": listing.get("closure_reason")}
    result["seller"] = {"id": data["seller_uid"], "name": seller["name"] if seller else ""}
    return JsonResponse(result)


@never_cache
@require_http_methods(["POST"])
@firebase_role("BUYER", "SELLER")
@guarded
def proposal_resolution(request, proposal_id, action):
    statuses = {"aceptar": ("BUYER", "ACCEPTED"), "rechazar": ("BUYER", "REJECTED"), "cancelar": ("SELLER", "CANCELLED")}
    if action not in statuses:
        raise repository.ProposalNotFound()
    role, status = statuses[action]
    if request.user.role != role:
        return JsonResponse({"error": "El rol no permite esta operación."}, status=403)
    body(request, set())
    if not valid_document_id(proposal_id):
        raise repository.ProposalNotFound()
    return JsonResponse(payload(repository.resolve_proposal(request.user.uid, role, proposal_id, status)))


@never_cache
@require_http_methods(["PATCH", "DELETE"])
@firebase_role("SELLER")
@guarded
def edit_listing(request, listing_id):
    if not valid_document_id(listing_id):
        raise repository.ProposalNotFound()
    if request.method == "DELETE":
        listing = repository.withdraw_listing(request.user.uid, listing_id)
        return JsonResponse({
            "id": listing_id,
            "availability": repository.listing_availability(listing),
            "closure_reason": listing.get("closure_reason"),
        })
    if request.content_type != "application/json":
        raise InvalidInput()
    try:
        data = json.loads(request.body)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise InvalidInput() from None
    if not isinstance(data, dict):
        raise InvalidInput()
    allowed_aliases = {alias for aliases in FIELD_ALIASES.values() for alias in aliases}
    allowed = allowed_aliases | {"expected_version", "photos"}
    if set(data) - allowed:
        raise InvalidInput()
    if "photos" in data:
        if not isinstance(data["photos"], list):
            raise InvalidInput()
    if "expected_version" in data and type(data["expected_version"]) is not int:
        raise InvalidInput()
    photo_changes = data.pop("photos", None)
    expected = data.pop("expected_version", None)
    if expected is None:
        raise InvalidInput()
    if not data and photo_changes is None:
        raise InvalidInput()
    if data:
        values, errors = validate_property(data)
        if errors:
            return JsonResponse({"errors": errors}, status=400)
        values["price_cents"] = int(values.pop("price") * 100)
        values["surface_hundredths"] = int(values.pop("surface") * 100)
        changes = values
    else:
        changes = {}
    if photo_changes is not None:
        changes["photos"] = photo_changes
    if expected is not None:
        changes["expected_version"] = expected
    listing = repository.update_listing(request.user.uid, listing_id, changes)
    return JsonResponse({**listing_item(listing_id, listing), "edit_version": listing.get("edit_version", 1),
                         "availability": repository.listing_availability(listing)})

@never_cache
@require_http_methods(["POST"])
@firebase_role("SELLER")
@guarded
def edit_listing_photos(request, listing_id):
    if not valid_document_id(listing_id):
        raise repository.ProposalNotFound()
    if not request.content_type.startswith("multipart/form-data"):
        raise InvalidInput()
    keep_urls = None
    if "keep" in request.POST:
        try:
            keep_urls = json.loads(request.POST["keep"])
        except (ValueError, UnicodeDecodeError, RecursionError):
            raise InvalidInput() from None
    photos = photo_uploads(request.FILES)
    if photos:
        errors = validate_photos(photos)
        if errors:
            return JsonResponse({"errors": errors}, status=400)
    try:
        expected = int(request.POST["expected_version"]) if "expected_version" in request.POST else None
    except (TypeError, ValueError):
        raise InvalidInput()
    if expected is None:
        raise InvalidInput()
    listing = repository.update_listing_photos(
        request.user.uid, listing_id, keep_urls=keep_urls,
        new_photos=photos, expected_version=expected)
    return JsonResponse({**listing_item(listing_id, listing), "edit_version": listing.get("edit_version", 1),
                         "availability": repository.listing_availability(listing)})

@never_cache
@require_http_methods(["DELETE"])
@firebase_role("SELLER")
@guarded
def withdraw_listing(request, listing_id):
    if not valid_document_id(listing_id):
        raise repository.ProposalNotFound()
    listing = repository.withdraw_listing(request.user.uid, listing_id)
    return JsonResponse({
        "id": listing_id,
        "availability": repository.listing_availability(listing),
        "closure_reason": listing.get("closure_reason"),
    })

@never_cache
@require_http_methods(["PUT"])
@firebase_role("SELLER")
@guarded
def availability(request, listing_id):
    if not valid_document_id(listing_id):
        raise repository.ProposalNotFound()
    data = body(request, {"availability"})
    if not isinstance(data["availability"], str) or data["availability"] not in {"ACTIVE", "PAUSED"}:
        raise InvalidInput()
    listing = repository.update_listing(request.user.uid, listing_id, data)
    return JsonResponse({"id": listing_id, "availability": repository.listing_availability(listing)})

