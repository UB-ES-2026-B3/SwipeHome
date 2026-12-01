"""US10: consulta, edición y gestión de disponibilidad de anuncios propios."""
import json
import logging
from functools import wraps

from django.http import JsonResponse
from django.http.multipartparser import MultiPartParserError
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_http_methods

from accounts import repository
from accounts.authentication import firebase_role
from accounts.pagination import InvalidQuery, timestamp, valid_document_id
from .serialization import listing_item
from .validation import FIELD_ALIASES, photo_uploads, validate_photos, validate_property

logger = logging.getLogger(__name__)


class InvalidInput(ValueError):
    pass


def guarded(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        try:
            return view(*args, **kwargs)
        except (repository.ProposalNotFound, repository.ListingNotFound):
            return JsonResponse({"error": "Recurso no encontrado."}, status=404)
        except repository.DecisionConflict:
            return JsonResponse({"error": "La operación es incompatible con el estado actual."}, status=409)
        except repository.InvalidPhotos as photo_err:
            return JsonResponse({"errors": {"photos": str(photo_err)}}, status=400)
        except (InvalidInput, InvalidQuery):
            return JsonResponse({"error": "Los datos no son válidos."}, status=400)
        except Exception as error:
            logger.error("Falló la operación de gestión (%s).", type(error).__name__)
            return JsonResponse({"error": "No se pudo completar la operación."}, status=500)
    return wrapped


def _parse_version(value):
    if isinstance(value, bool):
        raise InvalidInput("Versión inválida.")
    if isinstance(value, int) and value >= 1:
        return value
    if isinstance(value, str) and value.isascii() and value.isdecimal():
        parsed = int(value)
        if parsed >= 1:
            return parsed
    raise InvalidInput("Versión inválida.")


def _extract_version_from_body(request, *, required=True):
    if not request.body:
        if required:
            raise InvalidInput("Se requiere una versión.")
        return None
    if request.content_type != "application/json":
        if required:
            raise InvalidInput("Se requiere una versión.")
        return None
    try:
        data = json.loads(request.body)
        if not isinstance(data, dict):
            raise InvalidInput("Se requiere un objeto JSON.")
        version = data.get("version")
        if version is not None:
            return _parse_version(version)
        if required:
            raise InvalidInput("Se requiere una versión.")
        return None
    except json.JSONDecodeError:
        raise InvalidInput("JSON malformado.")


@never_cache
@require_http_methods(["GET"])
@firebase_role("SELLER")
@guarded
def my_listings(request):
    """GET /api/inmuebles/mios: publicaciones propias del vendedor con estado y acciones."""
    records = repository.get_seller_management_listings(request.user.uid)
    return JsonResponse({"items": records, "properties": records}, status=200)


@never_cache
@require_http_methods(["GET"])
@firebase_role("SELLER")
@guarded
def listing_management_detail(request, listing_id):
    """GET /api/inmuebles/{id}/gestion: detalle de un anuncio propio para gestionarlo."""
    if not valid_document_id(listing_id):
        raise repository.ProposalNotFound()
    detail = repository.get_listing_for_management(request.user.uid, listing_id)
    return JsonResponse(detail, status=200)


@never_cache
@require_http_methods(["PATCH"])
@firebase_role("SELLER")
@guarded
def edit_listing(request, listing_id):
    """PATCH /api/inmuebles/{id}: modificar datos y fotografías con control de versión."""
    if not valid_document_id(listing_id):
        raise repository.ProposalNotFound()

    expected_version = None
    new_photos = None
    retained_photos = None
    photo_order = None
    existing_edit_data = None
    provided_fields = None

    if request.content_type == "application/json":
        try:
            data = json.loads(request.body)
        except (ValueError, UnicodeDecodeError, RecursionError):
            raise InvalidInput()
        if not isinstance(data, dict):
            raise InvalidInput()

        # No se permite cambiar identificador ni propietario
        if "id" in data and str(data["id"]) != str(listing_id):
            return JsonResponse({"errors": {"id": "No se permite cambiar el identificador."}}, status=400)
        if "seller_uid" in data and str(data["seller_uid"]) != str(request.user.uid):
            return JsonResponse({"errors": {"seller_uid": "No se permite cambiar el propietario."}}, status=400)
        if "owner" in data and str(data["owner"]) != str(request.user.uid):
            return JsonResponse({"errors": {"owner": "No se permite cambiar el propietario."}}, status=400)
        if "propietario" in data and str(data["propietario"]) != str(request.user.uid):
            return JsonResponse({"errors": {"propietario": "No se permite cambiar el propietario."}}, status=400)

        if "version" not in data:
            raise InvalidInput("Se requiere una versión.")
        if "version" in data:
            v = data["version"]
            try:
                expected_version = _parse_version(v)
            except InvalidInput:
                return JsonResponse({"errors": {"version": "Versión inválida."}}, status=400)

        if "photos" in data:
            photos_val = data["photos"]
            if not isinstance(photos_val, list) or not photos_val:
                return JsonResponse({"errors": {"photos": "La edición no puede dejar el anuncio sin imágenes válidas."}}, status=400)
            if any(not isinstance(p, str) or not p.strip() for p in photos_val):
                return JsonResponse({"errors": {"photos": "Formato de fotografía inválido."}}, status=400)
            if len(photos_val) > 10:
                return JsonResponse({"errors": {"photos": "Se permiten como máximo 10 fotografías."}}, status=400)
            retained_photos = photos_val

        existing = repository.get_listing(listing_id)
        if not existing or existing.get("seller_uid") != request.user.uid:
            raise repository.ProposalNotFound()
        existing_edit_data = {
            "title": existing.get("title", ""),
            "street": existing.get("street", ""),
            "city": existing.get("city", ""),
            "postal_code": existing.get("postal_code", ""),
            "description": existing.get("description", ""),
            "price": str(existing.get("price_cents", 0) / 100),
            "surface": str(existing.get("surface_hundredths", 0) / 100),
            "bedrooms": existing.get("bedrooms", 0),
            "bathrooms": existing.get("bathrooms", 0),
            "people": existing.get("people", 0),
            "shared_accommodation": "Sí" if existing.get("shared_accommodation") else "No",
        }

        patch_data = {**existing_edit_data, **data}
        values, errors = validate_property(patch_data)
        if errors:
            return JsonResponse({"errors": errors}, status=400)
        values["price_cents"] = int(values.pop("price") * 100)
        values["surface_hundredths"] = int(values.pop("surface") * 100)
        provided_fields = {
            field for field, aliases in FIELD_ALIASES.items()
            if any(alias in data for alias in aliases)
        }

    elif request.content_type.startswith("multipart/form-data"):
        # Django only populates request.POST/FILES for POST; for PATCH we need
        # to parse manually when they are empty despite the body being present.
        if request.POST or request.FILES:
            post_data = request.POST
            files_data = request.FILES
        else:
            from django.http.multipartparser import MultiPartParser
            try:
                post_data, files_data = MultiPartParser(
                    request.META, request, request.upload_handlers
                ).parse()
            except MultiPartParserError:
                raise InvalidInput("Multipart inválido.") from None
        data = post_data
        if "id" in data and str(data["id"]) != str(listing_id):
            return JsonResponse({"errors": {"id": "No se permite cambiar el identificador."}}, status=400)
        if "seller_uid" in data and str(data["seller_uid"]) != str(request.user.uid):
            return JsonResponse({"errors": {"seller_uid": "No se permite cambiar el propietario."}}, status=400)
        if "owner" in data and str(data["owner"]) != str(request.user.uid):
            return JsonResponse({"errors": {"owner": "No se permite cambiar el propietario."}}, status=400)
        if "propietario" in data and str(data["propietario"]) != str(request.user.uid):
            return JsonResponse({"errors": {"propietario": "No se permite cambiar el propietario."}}, status=400)

        if "version" not in data:
            raise InvalidInput("Se requiere una versión.")
        if "version" in data:
            v = data["version"]
            try:
                expected_version = _parse_version(v)
            except InvalidInput:
                return JsonResponse({"errors": {"version": "Versión inválida."}}, status=400)

        retained_raw = (data.getlist("existing_photos") or
                        data.getlist("retained_photos") or
                        data.getlist("photos"))
        if not retained_raw and "existing_photos" in data:
            retained_raw = [data["existing_photos"]]
        if len(retained_raw) == 1 and retained_raw[0].strip().startswith("["):
            try:
                retained_raw = json.loads(retained_raw[0])
            except Exception:
                pass
        if retained_raw:
            retained_photos = [p for p in retained_raw if isinstance(p, str) and p.strip()]
        elif "existing_photos" in data or "retained_photos" in data:
            retained_photos = []

        new_photos = photo_uploads(files_data)
        if "photo_order" in data:
            try:
                photo_order = json.loads(data["photo_order"])
            except (ValueError, TypeError):
                raise InvalidInput("Orden de fotografías inválido.")
            if not isinstance(photo_order, list) or retained_photos is None:
                raise InvalidInput("Orden de fotografías inválido.")
            expected = {
                *(("existing", index) for index in range(len(retained_photos))),
                *(("new", index) for index in range(len(new_photos))),
            }
            parsed = []
            for item in photo_order:
                if (not isinstance(item, dict) or set(item) != {"type", "index"}
                        or item["type"] not in ("existing", "new")
                        or isinstance(item["index"], bool) or not isinstance(item["index"], int)):
                    raise InvalidInput("Orden de fotografías inválido.")
                parsed.append((item["type"], item["index"]))
            if len(parsed) != len(expected) or set(parsed) != expected:
                raise InvalidInput("Orden de fotografías inválido.")
        errors = {}
        if new_photos:
            photo_errs = validate_photos(new_photos)
            if photo_errs:
                errors.update(photo_errs)

        if retained_photos is not None and not retained_photos and not new_photos:
            errors["photos"] = "La edición no puede dejar el anuncio sin imágenes válidas."
        if retained_photos is not None and (len(retained_photos) + len(new_photos)) > 10:
            errors["photos"] = "Se permiten como máximo 10 fotografías."

        if errors:
            return JsonResponse({"errors": errors}, status=400)
        existing = repository.get_listing(listing_id)
        if not existing or existing.get("seller_uid") != request.user.uid:
            raise repository.ProposalNotFound()
        existing_edit_data = {
            "title": existing.get("title", ""),
            "street": existing.get("street", ""),
            "city": existing.get("city", ""),
            "postal_code": existing.get("postal_code", ""),
            "description": existing.get("description", ""),
            "price": str(existing.get("price_cents", 0) / 100),
            "surface": str(existing.get("surface_hundredths", 0) / 100),
            "bedrooms": existing.get("bedrooms", 0),
            "bathrooms": existing.get("bathrooms", 0),
            "people": existing.get("people", 0),
            "shared_accommodation": "Sí" if existing.get("shared_accommodation") else "No",
        }
        patch_data = {**existing_edit_data, **{k: v for k, v in data.items()
                                             if k in {"title", "street", "city", "postal_code",
                                                      "description", "price", "surface", "bedrooms",
                                                      "bathrooms", "people", "shared_accommodation"}}}
        values, prop_errs = validate_property(patch_data)
        if prop_errs:
            errors.update(prop_errs)
            return JsonResponse({"errors": errors}, status=400)
        values["price_cents"] = int(values.pop("price") * 100)
        values["surface_hundredths"] = int(values.pop("surface") * 100)
        provided_fields = {
            field for field, aliases in FIELD_ALIASES.items()
            if any(alias in data for alias in aliases)
        }

    else:
        raise InvalidInput("Tipo de contenido no admitido.")

    listing = repository.update_listing_full(
        request.user.uid,
        listing_id,
        values,
        new_photos=new_photos,
        retained_photos=retained_photos,
        photo_order=photo_order,
        expected_version=expected_version,
        provided_fields=provided_fields,
    )
    result = listing_item(listing_id, listing)
    result["version"] = int(listing.get("version", 1))
    result["availability"] = repository.listing_availability(listing)
    result["closure_reason"] = repository.listing_closure_reason(listing)
    result["updated_at"] = timestamp(listing.get("updated_at")) if listing.get("updated_at") else None
    return JsonResponse(result, status=200)


@never_cache
@require_http_methods(["POST"])
@firebase_role("SELLER")
@guarded
def pause_listing(request, listing_id):
    """POST /api/inmuebles/{id}/pausar: pausar un anuncio activo."""
    if not valid_document_id(listing_id):
        raise repository.ProposalNotFound()
    expected_version = _extract_version_from_body(request)
    result = repository.pause_listing(request.user.uid, listing_id, expected_version=expected_version)
    return JsonResponse(result, status=200)


@never_cache
@require_http_methods(["POST"])
@firebase_role("SELLER")
@guarded
def reactivate_listing(request, listing_id):
    """POST /api/inmuebles/{id}/reactivar: reactivar un anuncio pausado."""
    if not valid_document_id(listing_id):
        raise repository.ProposalNotFound()
    expected_version = _extract_version_from_body(request)
    result = repository.reactivate_listing(request.user.uid, listing_id, expected_version=expected_version)
    return JsonResponse(result, status=200)


@never_cache
@require_http_methods(["POST"])
@firebase_role("SELLER")
@guarded
def withdraw_listing(request, listing_id):
    """POST /api/inmuebles/{id}/retirar: cerrar manualmente el anuncio."""
    if not valid_document_id(listing_id):
        raise repository.ProposalNotFound()
    expected_version = _extract_version_from_body(request)
    result = repository.withdraw_listing(request.user.uid, listing_id, expected_version=expected_version)
    return JsonResponse(result, status=200)
