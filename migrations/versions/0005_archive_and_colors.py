"""archive status, registration deadline, team colors

Revision ID: 0005
Revises: 0004
Create Date: 2026-11-01 12:00:00.000000
"""

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

TEAM_COLORS = 8  # domain.teams.TEAM_COLORS на момент миграции


def _hackstatus_check(*values: str) -> None:
    # CHECK, как его создаёт enum_col (models.py): имя ck_hackstatus, VARCHAR(32)
    op.drop_constraint("ck_hackstatus", "hackathon", type_="check")
    listed = ", ".join(f"'{v}'" for v in values)
    op.create_check_constraint("ck_hackstatus", "hackathon", f"status IN ({listed})")


def upgrade() -> None:
    op.add_column(
        "hackathon", sa.Column("registration_closes_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column("team", sa.Column("color", sa.Integer(), server_default="0", nullable=False))
    # Существующим командам — цвета по кругу в порядке id (как «наименее используемый»
    # при создании по одной). Оконные функции в UPDATE ... SET PostgreSQL не пускает.
    op.execute(
        "UPDATE team t SET color = n.c FROM ("
        f"SELECT id, (row_number() OVER (ORDER BY id) - 1) % {TEAM_COLORS} AS c FROM team"
        ") n WHERE t.id = n.id"
    )
    _hackstatus_check("review", "pool", "rejected", "archived")


def downgrade() -> None:
    op.execute("UPDATE hackathon SET status = 'pool' WHERE status = 'archived'")
    _hackstatus_check("review", "pool", "rejected")
    op.drop_column("team", "color")
    op.drop_column("hackathon", "registration_closes_at")
