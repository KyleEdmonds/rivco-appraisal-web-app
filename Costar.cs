// ---------------------------------------------------------------------------
// Costar.cs — CoStar comp import.
//
// The appraiser exports comps from CoStar as a spreadsheet and uploads it from
// the Sales tab. Parsing happens server-side with the same streaming xlsx
// reader Rule 2 uses (Rule2.ReadFile), so the browser needs no spreadsheet
// library and the two import paths stay byte-compatible.
//
// Values are returned verbatim — no rounding, no unit conversion, no header
// rewriting. The CoStar header -> comp field mapping lives in
// wwwroot/js/core.js (parseCostarRows) so it can be tuned against a real
// export without a rebuild.
// ---------------------------------------------------------------------------

namespace RivCo;

public static class Costar
{
    // Upload extensions accepted. .csv is allowed because CoStar can export to
    // it and Rule2.ReadFile already handles both shapes.
    private static readonly string[] AllowedExts = { ".xlsx", ".csv" };

    public static void Map(WebApplication app)
    {
        app.MapPost("/api/costar/parse", async (HttpContext ctx) =>
        {
            if (!ctx.Request.HasFormContentType)
                return Results.BadRequest(new { error = "expected multipart form" });

            var form = await ctx.Request.ReadFormAsync();
            var file = form.Files.FirstOrDefault();
            if (file is null || file.Length == 0)
                return Results.BadRequest(new { error = "no file" });

            var ext = Path.GetExtension(file.FileName).ToLowerInvariant();
            if (!AllowedExts.Contains(ext))
                return Results.BadRequest(new { error = "expected a .xlsx or .csv export" });

            // Rule2.ReadFile takes a path, not a stream — stage the upload in
            // the temp dir and remove it either way.
            var tmp = Path.Combine(Path.GetTempPath(), $"costar_{Guid.NewGuid():N}{ext}");
            try
            {
                await using (var fs = File.Create(tmp))
                    await file.CopyToAsync(fs);

                var rows = Rule2.ReadFile(tmp);
                return Results.Ok(new { name = file.FileName, rows });
            }
            finally
            {
                try { File.Delete(tmp); } catch { /* temp file — best effort */ }
            }
        });
    }
}