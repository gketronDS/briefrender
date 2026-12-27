output "open_the_app" {
  description = "Run this on your computer and leave it running, then open http://127.0.0.1:4181/ there."
  value       = "aws ssm start-session --region ${var.region} --target ${module.server.instance_id} --document-name AWS-StartPortForwardingSession --parameters portNumber=4181,localPortNumber=4181"
}

output "server_id" {
  value = module.server.instance_id
}

output "secrets_to_fill_in" {
  description = "The app starts by itself once each of these has a value."
  value       = module.server.secret_names
}

output "database_address" {
  value = module.database.address
}

output "database_admin_secret" {
  description = "Where Amazon keeps the password of the database's administrator. Not the password itself."
  value       = module.database.admin_secret_arn
}

output "files_bucket" {
  value = module.files.bucket
}

output "tracking_records_bucket" {
  value = module.tracking_records.bucket
}

# What the code that starts a worker needs to know. It must also ask for a public address
# (assignPublicIp: ENABLED), because the network has no other way out.
output "worker" {
  value = {
    cluster_arn         = module.worker.cluster_arn
    task_definition_arn = module.worker.task_definition_arn
    subnet_ids          = module.network.public_subnet_ids
    security_group_id   = module.worker.security_group_id
  }
}
