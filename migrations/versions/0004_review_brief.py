"""review brief (досье хака для ревью)

Revision ID: 0004
Revises: 0003
Create Date: 2026-10-30 12:00:00.000000
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "review_brief",
        sa.Column("hackathon_id", sa.Integer(), nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                "pending",
                "ready",
                "failed",
                name="ck_briefstatus",
                native_enum=False,
                create_constraint=True,
                length=32,
            ),
            nullable=False,
        ),
        sa.Column("data", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "duplicates",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("generation", sa.Integer(), server_default="0", nullable=False),
        sa.Column("error", sa.Text(), server_default="", nullable=False),
        sa.Column("source_updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("notified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(["hackathon_id"], ["hackathon.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("hackathon_id"),
    )
    # Хаки, уже ждущие ревью: суперадмину о них написал прежний submit — досье соберётся,
    # но второго сообщения не будет.
    op.execute(
        "INSERT INTO review_brief (hackathon_id, status, notified_at) "
        "SELECT id, 'pending', now() FROM hackathon WHERE status = 'review'"
    )


def downgrade() -> None:
    op.drop_table("review_brief")
