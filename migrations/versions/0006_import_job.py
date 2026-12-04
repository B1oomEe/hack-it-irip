"""import job (разбор ссылки фоновой задачей)

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-01 18:00:00.000000
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def _enum(name: str, *values: str) -> sa.Enum:
    # как enum_col (models.py): VARCHAR(32) + CHECK
    return sa.Enum(*values, name=name, native_enum=False, create_constraint=True, length=32)


def upgrade() -> None:
    op.create_table(
        "import_job",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("url", sa.Text(), nullable=False),
        sa.Column("status", _enum("ck_importstatus", "running", "done", "failed"), nullable=False),
        sa.Column(
            "step",
            _enum("ck_importstep", "fetch", "render", "ai", "check", "dups"),
            nullable=True,
        ),
        sa.Column(
            "steps_done", sa.ARRAY(sa.Text()), server_default=sa.text("'{}'"), nullable=False
        ),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("error", sa.Text(), server_default="", nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_import_job_user_id", "import_job", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_import_job_user_id", table_name="import_job")
    op.drop_table("import_job")
