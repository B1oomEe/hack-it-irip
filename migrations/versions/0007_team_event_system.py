"""team_event.system и subject_user_id (дела новичка в команде)

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-02 12:00:00.000000
"""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("team_event", sa.Column("system", sa.String(length=8), nullable=True))
    op.add_column("team_event", sa.Column("subject_user_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "team_event_subject_user_id_fkey", "team_event", "user", ["subject_user_id"], ["id"]
    )
    op.create_check_constraint(
        "ck_team_event_system", "team_event", "system IN ('reg', 'ask', 'add')"
    )


def downgrade() -> None:
    op.drop_constraint("ck_team_event_system", "team_event", type_="check")
    op.drop_constraint("team_event_subject_user_id_fkey", "team_event", type_="foreignkey")
    op.drop_column("team_event", "subject_user_id")
    op.drop_column("team_event", "system")
