using System.IO.Compression;
using System.Text;

static class Fixtures
{
    public static byte[] Pdf(string code)
    {
        var line = $"BT /F1 24 Tf 70 650 Td (Document ID: {code}) Tj ET\n";
        string[] objects = [
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            $"<< /Length {line.Length} >>\nstream\n{line}endstream"];
        var pdf = "%PDF-1.4\n";
        var refs = "xref\n0 6\n0000000000 65535 f \n";
        for (int i = 0; i < objects.Length; i++)
        {
            refs += $"{pdf.Length:D10} 00000 n \n";
            pdf += $"{i + 1} 0 obj\n{objects[i]}\nendobj\n";
        }
        return Encoding.ASCII.GetBytes(pdf + refs + $"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{pdf.Length}\n%%EOF\n");
    }

    public static byte[] Word(string code)
    {
        using var buffer = new MemoryStream();
        using (var zip = new ZipArchive(buffer, ZipArchiveMode.Create, true))
        {
            void Add(string path, string xml)
            {
                using var w = new StreamWriter(zip.CreateEntry(path).Open());
                w.Write(xml);
            }
            Add("[Content_Types].xml", """<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>""");
            Add("_rels/.rels", """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>""");
            Add("word/document.xml", $"""<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Document ID: {code}</w:t></w:r></w:p></w:body></w:document>""");
        }
        return buffer.ToArray();
    }
}
