output "app_image_repository" {
  description = "Where the app's image is pushed to."
  value       = aws_ecr_repository.app.repository_url
}
