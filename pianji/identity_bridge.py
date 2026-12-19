"""Identity API owns no state: authorization and sessions remain in Bridge."""
from .api import api
from .services import identities


class IdentityBridge:
    @api
    def list_identities(self):
        return identities.list_identities(self._library())

    @api
    def create_identity(self, name):
        return identities.create_identity(self._library(), name)

    @api
    def update_identity(self, id, name=None, cover_photo_id=None):
        return identities.update_identity(self._library(), id, name, cover_photo_id)

    @api
    def merge_identities(self, source_ids, target_id):
        return identities.merge_identities(self._library(), source_ids, target_id)

    @api
    def link_person_identity(self, person_id, identity_id):
        return identities.link_person_identity(self._library(), person_id, identity_id)

    @api
    def unlink_person_identity(self, person_id):
        return identities.unlink_person_identity(self._library(), person_id)

    @api
    def delete_identity(self, identity_id):
        return identities.delete_identity(self._library(), identity_id)

    @api
    def get_photo_faces(self, photo_id):
        return identities.get_photo_faces(self._library(), photo_id)

    @api
    def assign_face_identity(self, face_id, identity_id):
        return identities.assign_face_identity(self._library(), face_id, identity_id)

    @api
    def add_photo_identity(self, photo_id, identity_id, box=None):
        return identities.add_photo_identity(self._library(), photo_id, identity_id, box)
