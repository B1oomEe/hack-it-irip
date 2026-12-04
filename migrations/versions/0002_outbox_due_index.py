"""outbox due index

Revision ID: 0002
Revises: 0001
Create Date: 2026-10-29 14:00:00.000000
"""

from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("ix_outbox_status_send_after", "outbox", ["status", "send_after"])


def downgrade() -> None:
    op.drop_index("ix_outbox_status_send_after", table_name="outbox")
