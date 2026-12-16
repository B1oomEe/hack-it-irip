"""Комплект материалов хранится независимо от текущего выбора кейсов."""

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "submission",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "participation_id",
            sa.Integer,
            sa.ForeignKey("participation.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("case_id", sa.Integer, sa.ForeignKey("case.id"), nullable=False),
        sa.Column("revision", sa.Integer, server_default="0", nullable=False),
        sa.Column("confirmed_at", sa.DateTime(timezone=True)),
        sa.Column("confirmed_by", sa.Integer, sa.ForeignKey("user.id")),
        sa.UniqueConstraint("participation_id", "case_id", name="uq_submission_case"),
    )
    op.create_table(
        "submission_item",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "submission_id",
            sa.Integer,
            sa.ForeignKey("submission.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("title_key", sa.Text, nullable=False),
        sa.Column("assignee_id", sa.Integer, sa.ForeignKey("user.id")),
        sa.Column("url", sa.Text),
        sa.UniqueConstraint("submission_id", "title_key", name="uq_submission_title"),
    )


def downgrade() -> None:
    op.drop_table("submission_item")
    op.drop_table("submission")
