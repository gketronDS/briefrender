output "vpc_id" {
  value = aws_vpc.this.id
}

output "public_subnet_ids" {
  value = aws_subnet.public[*].id

  # What starts in these subnets needs the internet at once, so it has to wait for the way out.
  depends_on = [aws_route_table_association.public]
}

output "database_subnet_ids" {
  value = aws_subnet.database[*].id
}
