using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Cafe.API.Data;

#nullable disable

namespace Cafe.API.Migrations
{
    /// <summary>Дата, исполнитель и причина полного возврата заказа</summary>
    [DbContext(typeof(ApplicationDbContext))]
    [Migration("20261124120000_OrderRefundTracking")]
    public partial class OrderRefundTracking : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_at timestamp without time zone;");
            migrationBuilder.Sql("ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_by integer;");
            migrationBuilder.Sql("ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_reason character varying(300);");
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("ALTER TABLE orders DROP COLUMN IF EXISTS refund_reason;");
            migrationBuilder.Sql("ALTER TABLE orders DROP COLUMN IF EXISTS refunded_by;");
            migrationBuilder.Sql("ALTER TABLE orders DROP COLUMN IF EXISTS refunded_at;");
        }
    }
}
